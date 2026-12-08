-- TripMate migration 20261201100000 (#14): pre-trip and post-trip expenses (M8, ADR-072; forward-only)
--
-- WHY: advance bookings (hotels, tickets) and legitimate post-trip charges could not be recorded because an expense date had to lie
-- inside the trip's dates. ADR-043(a)'s purpose is consistency, which is kept: an expense date must lie in a BOUNDED WINDOW around the
-- trip, from 365 days before the start to 180 days after the end. The bounds stop typing mistakes and garbage dates.
--
-- WHAT: one helper, the window check used by create/update (expense_check_state) and restore (restore_expense), and the trip-date guard
-- (assert_expenses_within_dates), which now refuses a trip-date change only when it would push an expense OUTSIDE THE WINDOW of the new
-- dates (so moving the trip so that an expense becomes "before" or "after" the trip is allowed; the app regroups it).
-- No table, column, policy or grant changes. Existing expenses stay valid (their dates are inside the trip, which is inside the window).
-- Error codes are unchanged (outside_trip_dates, expenses_outside_dates) so existing callers keep working; their wording is updated in the app.
-- STATUS: written and tested locally; NOT applied to the live project until approved.

create or replace function public.expense_date_in_window(p_date date, p_start date, p_end date)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_date >= p_start - 365 and p_date <= p_end + 180;
$$;

revoke all on function public.expense_date_in_window(date, date, date) from public, anon, authenticated;

-- ADR-043(a) revised (ADR-072): no non-deleted expense may fall outside the allowed window of the trip's dates.
create or replace function public.assert_expenses_within_dates(p_trip_id uuid, p_start date, p_end date)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.expenses e
     where e.trip_id = p_trip_id and e.deleted_at is null and not public.expense_date_in_window(e.spent_on, p_start, p_end)
  ) then
    raise exception 'expenses_outside_dates' using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.assert_expenses_within_dates(uuid, date, date) from public, anon, authenticated;

create or replace function public.expense_check_state(
  p_trip_id uuid, p_spent_on date, p_category_key text, p_participants uuid[], p_payers jsonb)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_trip public.trips;
  v_cat  uuid;
begin
  select t.* into v_trip from public.trips t where t.id = p_trip_id;
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;
  if not public.expense_date_in_window(p_spent_on, v_trip.start_date, v_trip.end_date) then
    raise exception 'outside_trip_dates' using errcode = 'P0001';
  end if;
  if (select count(*) from public.trip_members m
       where m.trip_id = p_trip_id and m.status = 'active' and m.id = any(p_participants)) <> cardinality(p_participants) then
    raise exception 'participant_not_active' using errcode = 'P0001';
  end if;
  if (select count(*) from public.trip_members m
       where m.trip_id = p_trip_id and m.status = 'active' and m.id in (select p.member_id from public.expense_parse_payers(p_payers) p))
     <> (select count(*) from public.expense_parse_payers(p_payers)) then
    raise exception 'payer_not_active' using errcode = 'P0001';
  end if;
  if p_category_key is not null then
    select c.id into v_cat from public.categories c where c.key = p_category_key and c.trip_id is null and c.archived_at is null;
    if not found then
      raise exception 'category_not_found' using errcode = 'P0001';
    end if;
  end if;
  return v_cat;
end;
$$;

revoke all on function public.expense_check_state(uuid, date, text, uuid[], jsonb) from public, anon, authenticated;

create or replace function public.restore_expense(p_trip_id uuid, p_expense_id uuid, p_expected_version int)
returns table (expense_id uuid, version int, changed boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := (select auth.uid());
  v_ctx     record;
  v_ex      public.expenses;
  v_trip    public.trips;
  v_touched uuid[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false);
  select e.* into v_ex from public.expenses e where e.id = p_expense_id and e.trip_id = p_trip_id for update;
  if not found then
    raise exception 'expense_not_found' using errcode = 'P0001';
  end if;
  if not (v_ctx.caller_role = 'admin' or v_ex.created_by = v_ctx.caller_member_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_ex.version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_ex.deleted_at is null then
    return query select v_ex.id, v_ex.version, false; -- not deleted: safe to repeat
    return;
  end if;

  select t.* into v_trip from public.trips t where t.id = p_trip_id;
  if not public.expense_date_in_window(v_ex.spent_on, v_trip.start_date, v_trip.end_date) then
    raise exception 'outside_trip_dates' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(distinct m), '{}'::uuid[]) into v_touched
    from (select p.trip_member_id as m from public.expense_payers p where p.expense_id = v_ex.id
          union select s.trip_member_id from public.expense_splits s where s.expense_id = v_ex.id) x;
  update public.expenses e
     set deleted_at = null, deleted_by = null, updated_by = v_ctx.caller_member_id, version = e.version + 1
   where e.id = v_ex.id;
  perform public.expense_record_revision(v_ex.id, 'restore', v_ctx.caller_member_id);
  perform public.assert_former_members_settled(p_trip_id, v_touched);

  return query select v_ex.id, v_ex.version + 1, true;
end;
$$;

revoke all on function public.restore_expense(uuid, uuid, int) from public, anon;
grant execute on function public.restore_expense(uuid, uuid, int) to authenticated;
