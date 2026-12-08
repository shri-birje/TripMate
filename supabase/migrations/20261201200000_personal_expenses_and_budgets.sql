-- TripMate migration 20261201200000 (#15): private personal expenses, personal budgets and category budgets (M8; forward-only)
--
-- WHAT
--   * Personal expenses. The existing expenses.scope column ('shared' only until now) also allows 'personal'. A personal expense:
--       - has exactly one payer and one sharer, both its creator, so it can never create an obligation;
--       - is READABLE ONLY BY ITS CREATOR (row-level security on expenses, expense_payers, expense_splits and expense_revisions), also
--         against trip admins;
--       - is ignored by every shared balance (member_expense_net_minor and trip_member_balances count shared expenses only);
--       - can be changed or deleted only by its creator (a guard trigger), and its scope can never change.
--   * Budgets. Category budgets (trip-wide, set by admins, readable by members) and personal budgets (readable only by their owner).
--     The overall trip budget stays where it is (trips.budget_minor, set through update_trip).
-- Budgets are planning values and are never read by any balance function.
--
-- PRIVACY NOTE: the trip-date guard (assert_expenses_within_dates) now looks at SHARED expenses only, so an admin changing the trip's
-- dates can never learn from an error that someone holds a personal expense. A personal expense left outside the allowed window by a date
-- change stays valid and visible to its owner (the app shows it under "Before the trip" or "After the trip").
-- STATUS: written and tested locally; NOT applied to the live project until approved.

-- ---------------------------------------------------------------------------
-- 1. Scope
-- ---------------------------------------------------------------------------
alter table public.expenses drop constraint if exists expenses_scope_shared_only;
alter table public.expenses
  add constraint expenses_scope_values check (scope in ('shared', 'personal'));

comment on column public.expenses.scope is 'shared = visible to every active member and part of the balances; personal = visible only to its creator, never part of any balance.';

-- Who may read an expense (and therefore its payers, shares and history): an active member, and for a personal expense only its creator.
create or replace function public.can_read_expense(p_expense_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.expenses e
      join public.trip_members m on m.trip_id = e.trip_id
     where e.id = p_expense_id
       and m.user_id = (select auth.uid())
       and m.status = 'active'
       and (e.scope = 'shared' or m.id = e.created_by)
  );
$$;

revoke all on function public.can_read_expense(uuid) from public, anon;
grant execute on function public.can_read_expense(uuid) to authenticated;

drop policy if exists expenses_select_members on public.expenses;
create policy expenses_select_members on public.expenses
  for select to authenticated
  using (public.can_read_expense(id));

drop policy if exists expense_payers_select_members on public.expense_payers;
create policy expense_payers_select_members on public.expense_payers
  for select to authenticated
  using (public.can_read_expense(expense_id));

drop policy if exists expense_splits_select_members on public.expense_splits;
create policy expense_splits_select_members on public.expense_splits
  for select to authenticated
  using (public.can_read_expense(expense_id));

drop policy if exists expense_revisions_select_members on public.expense_revisions;
create policy expense_revisions_select_members on public.expense_revisions
  for select to authenticated
  using (public.can_read_expense(expense_id));

-- ---------------------------------------------------------------------------
-- 2. Guards: only the creator touches a personal expense; the scope never changes; the shape is exactly one payer and one sharer (the creator).
-- ---------------------------------------------------------------------------
create or replace function public.expenses_scope_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if new.scope = 'personal' and not exists (select 1 from public.trip_members m where m.id = new.created_by and m.trip_id = new.trip_id and m.user_id = v_uid) then
      raise exception 'not_allowed' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if new.scope is distinct from old.scope then
    raise exception 'scope_immutable' using errcode = 'P0001';
  end if;
  if old.scope = 'personal' and not exists (select 1 from public.trip_members m where m.id = old.created_by and m.trip_id = old.trip_id and m.user_id = v_uid) then
    raise exception 'expense_not_found' using errcode = 'P0001'; -- to anyone else it is as if it did not exist
  end if;
  return new;
end;
$$;

revoke all on function public.expenses_scope_guard() from public, anon, authenticated;

drop trigger if exists expenses_scope_guard on public.expenses;
create trigger expenses_scope_guard
  before insert or update on public.expenses
  for each row execute function public.expenses_scope_guard();

create or replace function public.personal_expense_shape_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.expenses e where e.id = new.expense_id and e.scope = 'personal' and e.created_by <> new.trip_member_id) then
    raise exception 'personal_expense_shape' using errcode = 'P0001';
  end if;
  return null;
end;
$$;

revoke all on function public.personal_expense_shape_check() from public, anon, authenticated;

drop trigger if exists expense_payers_personal_shape on public.expense_payers;
create constraint trigger expense_payers_personal_shape
  after insert or update on public.expense_payers
  deferrable initially deferred
  for each row execute function public.personal_expense_shape_check();

drop trigger if exists expense_splits_personal_shape on public.expense_splits;
create constraint trigger expense_splits_personal_shape
  after insert or update on public.expense_splits
  deferrable initially deferred
  for each row execute function public.personal_expense_shape_check();

-- ---------------------------------------------------------------------------
-- 3. Shared balances count SHARED expenses only (same signatures, same privileges).
-- ---------------------------------------------------------------------------
create or replace function public.member_expense_net_minor(p_trip_id uuid, p_member_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select (
    coalesce((select sum(p.paid_minor) from public.expense_payers p
               join public.expenses e on e.id = p.expense_id and e.trip_id = p.trip_id
              where e.trip_id = p_trip_id and e.deleted_at is null and e.scope = 'shared' and p.trip_member_id = p_member_id), 0)
    -
    coalesce((select sum(s.share_minor) from public.expense_splits s
               join public.expenses e on e.id = s.expense_id and e.trip_id = s.trip_id
              where e.trip_id = p_trip_id and e.deleted_at is null and e.scope = 'shared' and s.trip_member_id = p_member_id), 0)
  )::bigint;
$$;

revoke all on function public.member_expense_net_minor(uuid, uuid) from public, anon, authenticated;

create or replace function public.trip_member_balances(p_trip_id uuid)
returns table (member_id uuid, paid_minor bigint, share_minor bigint, sent_minor bigint, received_minor bigint, net_minor bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if public.trip_role_of(p_trip_id, v_uid) is null then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;
  return query
    select m.id,
           coalesce((select sum(p.paid_minor) from public.expense_payers p join public.expenses e on e.id = p.expense_id and e.trip_id = p.trip_id
                      where e.trip_id = p_trip_id and e.deleted_at is null and e.scope = 'shared' and p.trip_member_id = m.id), 0)::bigint,
           coalesce((select sum(s.share_minor) from public.expense_splits s join public.expenses e on e.id = s.expense_id and e.trip_id = s.trip_id
                      where e.trip_id = p_trip_id and e.deleted_at is null and e.scope = 'shared' and s.trip_member_id = m.id), 0)::bigint,
           coalesce((select sum(r.amount_minor) from public.repayments r
                      where r.trip_id = p_trip_id and r.status = 'confirmed' and r.from_member_id = m.id
                        and not exists (select 1 from public.repayment_reversals v where v.repayment_id = r.id and v.status = 'applied')), 0)::bigint,
           coalesce((select sum(r.amount_minor) from public.repayments r
                      where r.trip_id = p_trip_id and r.status = 'confirmed' and r.to_member_id = m.id
                        and not exists (select 1 from public.repayment_reversals v where v.repayment_id = r.id and v.status = 'applied')), 0)::bigint,
           public.member_net_minor(p_trip_id, m.id)
      from public.trip_members m
     where m.trip_id = p_trip_id
     order by m.id::text collate "C";
end;
$$;

revoke all on function public.trip_member_balances(uuid) from public, anon;
grant execute on function public.trip_member_balances(uuid) to authenticated;

-- The trip-date guard looks at SHARED expenses only (see the privacy note above).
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
     where e.trip_id = p_trip_id and e.deleted_at is null and e.scope = 'shared' and not public.expense_date_in_window(e.spent_on, p_start, p_end)
  ) then
    raise exception 'expenses_outside_dates' using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.assert_expenses_within_dates(uuid, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. create_personal_expense(): a private expense of the caller alone. Idempotent on the id, like create_expense.
-- ---------------------------------------------------------------------------
create or replace function public.create_personal_expense(
  p_trip_id      uuid,
  p_expense_id   uuid,
  p_title        text,
  p_amount_minor bigint,
  p_spent_on     date,
  p_category_key text,
  p_notes        text
)
returns table (expense_id uuid, version int, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := (select auth.uid());
  v_ctx     record;
  v_in      record;
  v_cat     uuid;
  v_payers  jsonb;
  v_parts   uuid[];
  v_request jsonb;
  v_ex      public.expenses;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false); -- an active member; trip lock; archived refused
  if p_expense_id is null then
    raise exception 'invalid_expense' using errcode = 'P0001';
  end if;
  v_parts := array[v_ctx.caller_member_id];
  v_payers := jsonb_build_array(jsonb_build_object('member_id', v_ctx.caller_member_id, 'paid_minor', p_amount_minor));

  select * into v_in from public.expense_check_shape(p_title, p_amount_minor, p_spent_on, p_notes, 'equal', v_parts, v_payers, null);
  v_request := public.expense_canonical(
    v_in.o_title, p_amount_minor, p_spent_on, p_category_key, v_in.o_notes, 'equal',
    public.expense_payers_json(v_payers), public.expense_splits_json_v2('equal', p_amount_minor, v_parts, null));

  select e.* into v_ex from public.expenses e where e.id = p_expense_id;
  if found then
    if v_ex.trip_id = p_trip_id and v_ex.created_by = v_ctx.caller_member_id and v_ex.scope = 'personal' and v_ex.deleted_at is null
       and public.expense_stored_canonical(v_ex.id) = v_request then
      return query select v_ex.id, v_ex.version, false;
      return;
    end if;
    raise exception 'expense_id_taken' using errcode = 'P0001';
  end if;

  v_cat := public.expense_check_state(p_trip_id, p_spent_on, p_category_key, v_parts, v_payers);
  if (select count(*) from public.expenses e where e.trip_id = p_trip_id and (e.scope = 'shared' or e.created_by = v_ctx.caller_member_id)) >= 2000 then
    raise exception 'too_many_expenses' using errcode = 'P0001';
  end if;

  insert into public.expenses (id, trip_id, title, amount_minor, category_id, spent_on, notes, split_method, scope, created_by)
  values (p_expense_id, p_trip_id, v_in.o_title, p_amount_minor, v_cat, p_spent_on, v_in.o_notes, 'equal', 'personal', v_ctx.caller_member_id)
  on conflict (id) do nothing;
  if not found then
    raise exception 'expense_id_taken' using errcode = 'P0001';
  end if;
  insert into public.expense_payers (expense_id, trip_id, trip_member_id, paid_minor) values (p_expense_id, p_trip_id, v_ctx.caller_member_id, p_amount_minor);
  insert into public.expense_splits (expense_id, trip_id, trip_member_id, share_minor, input_value) values (p_expense_id, p_trip_id, v_ctx.caller_member_id, p_amount_minor, null);
  perform public.expense_record_revision(p_expense_id, 'create', v_ctx.caller_member_id);

  return query select p_expense_id, 1, true;
end;
$$;

revoke all on function public.create_personal_expense(uuid, uuid, text, bigint, date, text, text) from public, anon;
grant execute on function public.create_personal_expense(uuid, uuid, text, bigint, date, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Budgets
-- ---------------------------------------------------------------------------
create table if not exists public.trip_category_budgets (
  trip_id      uuid not null references public.trips (id) on delete cascade,
  category_id  uuid not null references public.categories (id),
  amount_minor bigint not null constraint trip_category_budgets_amount check (amount_minor between 1 and 1000000000000),
  updated_by   uuid,
  updated_at   timestamptz not null default now(),
  primary key (trip_id, category_id)
);

comment on table public.trip_category_budgets is 'Planned spending per category for a trip. Set by admins through set_category_budget; readable by active members. A planning value only: never part of any balance.';

create table if not exists public.trip_member_budgets (
  trip_id      uuid not null,
  member_id    uuid not null,
  amount_minor bigint not null constraint trip_member_budgets_amount check (amount_minor between 1 and 1000000000000),
  updated_at   timestamptz not null default now(),
  primary key (trip_id, member_id),
  constraint trip_member_budgets_member_fk foreign key (member_id, trip_id) references public.trip_members (id, trip_id) deferrable initially deferred
);

comment on table public.trip_member_budgets is 'A member''s own private budget for a trip. Readable only by that member. Never part of any balance.';

alter table public.trip_category_budgets enable row level security;
alter table public.trip_member_budgets enable row level security;

revoke all on public.trip_category_budgets, public.trip_member_budgets from public, anon, authenticated;
grant select on public.trip_category_budgets, public.trip_member_budgets to authenticated;

drop policy if exists trip_category_budgets_select on public.trip_category_budgets;
create policy trip_category_budgets_select on public.trip_category_budgets
  for select to authenticated
  using (public.is_trip_member(trip_id));

drop policy if exists trip_member_budgets_select on public.trip_member_budgets;
create policy trip_member_budgets_select on public.trip_member_budgets
  for select to authenticated
  using (exists (select 1 from public.trip_members m where m.id = member_id and m.trip_id = trip_id and m.user_id = (select auth.uid()) and m.status = 'active'));

-- set_category_budget(): an admin sets (or, with null or 0, clears) the planned amount for one category of the trip.
create or replace function public.set_category_budget(p_trip_id uuid, p_category_key text, p_amount_minor bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ctx record;
  v_cat uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, true, false); -- an admin; archived refused
  select c.id into v_cat from public.categories c where c.key = p_category_key and c.trip_id is null and c.archived_at is null;
  if not found then
    raise exception 'category_not_found' using errcode = 'P0001';
  end if;
  if p_amount_minor is null or p_amount_minor = 0 then
    delete from public.trip_category_budgets b where b.trip_id = p_trip_id and b.category_id = v_cat;
    return;
  end if;
  if p_amount_minor < 0 or p_amount_minor > 1000000000000 then
    raise exception 'invalid_budget' using errcode = 'P0001';
  end if;
  insert into public.trip_category_budgets (trip_id, category_id, amount_minor, updated_by)
  values (p_trip_id, v_cat, p_amount_minor, v_ctx.caller_member_id)
  on conflict (trip_id, category_id) do update set amount_minor = excluded.amount_minor, updated_by = excluded.updated_by, updated_at = now();
end;
$$;

revoke all on function public.set_category_budget(uuid, text, bigint) from public, anon;
grant execute on function public.set_category_budget(uuid, text, bigint) to authenticated;

-- set_my_budget(): a member sets (or, with null or 0, clears) their own private budget for the trip.
create or replace function public.set_my_budget(p_trip_id uuid, p_amount_minor bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ctx record;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false);
  if p_amount_minor is null or p_amount_minor = 0 then
    delete from public.trip_member_budgets b where b.trip_id = p_trip_id and b.member_id = v_ctx.caller_member_id;
    return;
  end if;
  if p_amount_minor < 0 or p_amount_minor > 1000000000000 then
    raise exception 'invalid_budget' using errcode = 'P0001';
  end if;
  insert into public.trip_member_budgets (trip_id, member_id, amount_minor)
  values (p_trip_id, v_ctx.caller_member_id, p_amount_minor)
  on conflict (trip_id, member_id) do update set amount_minor = excluded.amount_minor, updated_at = now();
end;
$$;

revoke all on function public.set_my_budget(uuid, bigint) from public, anon;
grant execute on function public.set_my_budget(uuid, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. Privacy hardening: a personal expense of someone else is indistinguishable from a missing one.
-- The three change functions looked the row up BEFORE checking who may touch it, so an admin or member
-- holding a guessed id got not_allowed / version_conflict for a private expense but expense_not_found for
-- an unknown id. The lookup now only sees shared expenses and the caller's own personal expenses.
-- Also (ADR-072/074): an EXISTING personal expense whose date is now outside the window (the trip was moved)
-- stays editable and restorable while its date is unchanged; a new or changed date follows the window.
-- ---------------------------------------------------------------------------
drop function if exists public.expense_check_state(uuid, date, text, uuid[], jsonb);

create or replace function public.expense_check_state(
  p_trip_id uuid, p_spent_on date, p_category_key text, p_participants uuid[], p_payers jsonb, p_keep_date boolean default false)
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
  if not p_keep_date and not public.expense_date_in_window(p_spent_on, v_trip.start_date, v_trip.end_date) then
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

revoke all on function public.expense_check_state(uuid, date, text, uuid[], jsonb, boolean) from public, anon, authenticated;

create or replace function public.update_expense(
  p_trip_id          uuid,
  p_expense_id       uuid,
  p_expected_version int,
  p_title            text,
  p_amount_minor     bigint,
  p_spent_on         date,
  p_category_key     text,
  p_notes            text,
  p_split_method     text,
  p_participants     uuid[],
  p_payers           jsonb,
  p_split_inputs     jsonb default null
)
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
  v_in      record;
  v_cat     uuid;
  v_key     text;
  v_new     jsonb;
  v_touched uuid[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false);
  select e.* into v_ex from public.expenses e
   where e.id = p_expense_id and e.trip_id = p_trip_id
     and (e.scope <> 'personal' or e.created_by = v_ctx.caller_member_id) for update;
  if not found then
    raise exception 'expense_not_found' using errcode = 'P0001';
  end if;
  if not (v_ctx.caller_role = 'admin' or v_ex.created_by = v_ctx.caller_member_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_ex.version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_ex.deleted_at is not null then
    raise exception 'expense_deleted' using errcode = 'P0001';
  end if;

  select * into v_in from public.expense_check_shape(p_title, p_amount_minor, p_spent_on, p_notes, p_split_method, p_participants, p_payers, p_split_inputs);
  v_cat := public.expense_check_state(p_trip_id, p_spent_on, p_category_key, p_participants, p_payers,
    v_ex.scope = 'personal' and p_spent_on = v_ex.spent_on);
  v_key := case when v_cat is null then null else p_category_key end;
  v_new := public.expense_canonical(
    v_in.o_title, p_amount_minor, p_spent_on, v_key, v_in.o_notes, p_split_method,
    public.expense_payers_json(p_payers), public.expense_splits_json_v2(p_split_method, p_amount_minor, p_participants, p_split_inputs));

  if public.expense_stored_canonical(v_ex.id) = v_new then
    return query select v_ex.id, v_ex.version, false;
    return;
  end if;

  select coalesce(array_agg(distinct m), '{}'::uuid[]) into v_touched
    from (select p.trip_member_id as m from public.expense_payers p where p.expense_id = v_ex.id
          union select s.trip_member_id from public.expense_splits s where s.expense_id = v_ex.id) x;
  delete from public.expense_payers where expense_id = v_ex.id;
  delete from public.expense_splits where expense_id = v_ex.id;
  insert into public.expense_payers (expense_id, trip_id, trip_member_id, paid_minor)
  select v_ex.id, p_trip_id, p.member_id, p.paid_minor from public.expense_parse_payers(p_payers) p;
  insert into public.expense_splits (expense_id, trip_id, trip_member_id, share_minor, input_value)
  select v_ex.id, p_trip_id, d.member_id, d.share_minor, d.input_value
    from public.expense_derive_from_request(p_split_method, p_amount_minor, p_participants, p_split_inputs) d;
  update public.expenses e
     set title = v_in.o_title, amount_minor = p_amount_minor, category_id = v_cat, spent_on = p_spent_on, notes = v_in.o_notes,
         split_method = p_split_method, updated_by = v_ctx.caller_member_id, version = e.version + 1
   where e.id = v_ex.id;
  perform public.expense_record_revision(v_ex.id, 'update', v_ctx.caller_member_id);

  perform public.assert_former_members_settled(p_trip_id, v_touched);

  return query select v_ex.id, v_ex.version + 1, true;
end;
$$;

revoke all on function public.update_expense(uuid, uuid, int, text, bigint, date, text, text, text, uuid[], jsonb, jsonb) from public, anon;
grant execute on function public.update_expense(uuid, uuid, int, text, bigint, date, text, text, text, uuid[], jsonb, jsonb) to authenticated;

create or replace function public.delete_expense(p_trip_id uuid, p_expense_id uuid, p_expected_version int)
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
  v_touched uuid[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false);
  select e.* into v_ex from public.expenses e
   where e.id = p_expense_id and e.trip_id = p_trip_id
     and (e.scope <> 'personal' or e.created_by = v_ctx.caller_member_id) for update;
  if not found then
    raise exception 'expense_not_found' using errcode = 'P0001';
  end if;
  if not (v_ctx.caller_role = 'admin' or v_ex.created_by = v_ctx.caller_member_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_expected_version is null or v_ex.version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_ex.deleted_at is not null then
    return query select v_ex.id, v_ex.version, false; -- already deleted: safe to repeat
    return;
  end if;

  select coalesce(array_agg(distinct m), '{}'::uuid[]) into v_touched
    from (select p.trip_member_id as m from public.expense_payers p where p.expense_id = v_ex.id
          union select s.trip_member_id from public.expense_splits s where s.expense_id = v_ex.id) x;
  update public.expenses e
     set deleted_at = now(), deleted_by = v_ctx.caller_member_id, updated_by = v_ctx.caller_member_id, version = e.version + 1
   where e.id = v_ex.id;
  perform public.expense_record_revision(v_ex.id, 'delete', v_ctx.caller_member_id);
  perform public.assert_former_members_settled(p_trip_id, v_touched);

  return query select v_ex.id, v_ex.version + 1, true;
end;
$$;

revoke all on function public.delete_expense(uuid, uuid, int) from public, anon;
grant execute on function public.delete_expense(uuid, uuid, int) to authenticated;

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
  select e.* into v_ex from public.expenses e
   where e.id = p_expense_id and e.trip_id = p_trip_id
     and (e.scope <> 'personal' or e.created_by = v_ctx.caller_member_id) for update;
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
  if v_ex.scope <> 'personal' and not public.expense_date_in_window(v_ex.spent_on, v_trip.start_date, v_trip.end_date) then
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

-- ---------------------------------------------------------------------------
-- 12. create_expense(): scope-aware idempotency and a capacity check that cannot count other people's private expenses.
-- (a) A private expense of the caller with the same shape was treated as an idempotent retry of a SHARED create (it returned created = false
--     and the caller believed a shared expense existed). A retry now only matches a SHARED expense.
-- (b) The 2000-expense limit counted every row of the trip, so a member could learn from too_many_expenses how many private expenses
--     others had. It now counts shared expenses plus the caller's own personal ones (the same rule as create_personal_expense).
-- Residual (documented, not removable without a new identifier scheme): the client supplies the expense id, which is globally unique, so
-- expense_id_taken says only that SOME expense already uses that id. It reveals no content, trip, owner or scope.
-- ---------------------------------------------------------------------------
create or replace function public.create_expense(
  p_trip_id        uuid,
  p_expense_id     uuid,
  p_title          text,
  p_amount_minor   bigint,
  p_spent_on       date,
  p_category_key   text,
  p_notes          text,
  p_split_method   text,
  p_participants   uuid[],
  p_payers         jsonb,
  p_split_inputs   jsonb default null
)
returns table (expense_id uuid, version int, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := (select auth.uid());
  v_ctx     record;
  v_in      record;
  v_cat     uuid;
  v_request jsonb;
  v_ex      public.expenses;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, false, false);
  if p_expense_id is null then
    raise exception 'invalid_expense' using errcode = 'P0001';
  end if;

  select * into v_in from public.expense_check_shape(p_title, p_amount_minor, p_spent_on, p_notes, p_split_method, p_participants, p_payers, p_split_inputs);
  v_request := public.expense_canonical(
    v_in.o_title, p_amount_minor, p_spent_on, p_category_key, v_in.o_notes, p_split_method,
    public.expense_payers_json(p_payers), public.expense_splits_json_v2(p_split_method, p_amount_minor, p_participants, p_split_inputs));

  select e.* into v_ex from public.expenses e where e.id = p_expense_id;
  if found then
    if v_ex.trip_id = p_trip_id and v_ex.created_by = v_ctx.caller_member_id and v_ex.scope = 'shared' and v_ex.deleted_at is null
       and public.expense_stored_canonical(v_ex.id) = v_request then
      return query select v_ex.id, v_ex.version, false;
      return;
    end if;
    raise exception 'expense_id_taken' using errcode = 'P0001';
  end if;

  v_cat := public.expense_check_state(p_trip_id, p_spent_on, p_category_key, p_participants, p_payers);
  if (select count(*) from public.expenses e where e.trip_id = p_trip_id and (e.scope = 'shared' or e.created_by = v_ctx.caller_member_id)) >= 2000 then
    raise exception 'too_many_expenses' using errcode = 'P0001';
  end if;

  insert into public.expenses (id, trip_id, title, amount_minor, category_id, spent_on, notes, split_method, created_by)
  values (p_expense_id, p_trip_id, v_in.o_title, p_amount_minor, v_cat, p_spent_on, v_in.o_notes, p_split_method, v_ctx.caller_member_id)
  on conflict (id) do nothing;
  if not found then
    raise exception 'expense_id_taken' using errcode = 'P0001';
  end if;
  insert into public.expense_payers (expense_id, trip_id, trip_member_id, paid_minor)
  select p_expense_id, p_trip_id, p.member_id, p.paid_minor from public.expense_parse_payers(p_payers) p;
  insert into public.expense_splits (expense_id, trip_id, trip_member_id, share_minor, input_value)
  select p_expense_id, p_trip_id, d.member_id, d.share_minor, d.input_value
    from public.expense_derive_from_request(p_split_method, p_amount_minor, p_participants, p_split_inputs) d;
  perform public.expense_record_revision(p_expense_id, 'create', v_ctx.caller_member_id);

  return query select p_expense_id, 1, true;
end;
$$;

revoke all on function public.create_expense(uuid, uuid, text, bigint, date, text, text, text, uuid[], jsonb, jsonb) from public, anon;
grant execute on function public.create_expense(uuid, uuid, text, bigint, date, text, text, text, uuid[], jsonb, jsonb) to authenticated;
