-- Migration #22 (M9.1): trip itinerary + shared planning helper (LOCAL ONLY until approved; forward-only; does not touch migrations 1-20).
--
--   * public.plan_context(trip, write): PRIVATE helper used by every planning function (this and the next four migrations).
--       identifies the caller (auth.uid()), requires an ACTIVE member of the trip ("trip_not_found" otherwise - the same generic
--       answer for non-members, former members and unknown trips), and for writes it checks membership without a lock, locks the trip row FOR SHARE (the same lock order as member management and archive, which take it FOR UPDATE), then RE-VALIDATES membership and role under that lock, and refuses archived trips.
--       Not callable by the app.
--   * public.trip_activities: the itinerary. Times are LOCAL wall-clock 'time' (no timezone). Dates may fall outside the trip dates
--       (trip dates can change later): rows are never deleted or hidden because of that; the app flags them.
--       estimated_cost_minor is an ESTIMATE in the trip's own currency; nothing here touches expenses, balances or repayments.
--   * RPCs: add_activity, update_activity (version guard), delete_activity (creator or admin), set_activity_completed, reorder_activities.
--   * Read: any ACTIVE member (RLS select). No direct writes (select-only grant).
-- Errors (all P0001 unless noted): not_authenticated (28000), trip_not_found, trip_archived, not_found, version_conflict,
--   not_allowed, reorder_mismatch, limit_reached; bad field values raise check_violation (23514) naming the constraint.

create or replace function public.plan_context(p_trip_id uuid, p_write boolean)
returns public.trip_members
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_member public.trip_members;
  v_status text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  -- 1. Cheap check WITHOUT any lock, so a stranger can never take a lock on someone else's trip.
  select m.* into v_member
    from public.trip_members m
   where m.trip_id = p_trip_id and m.user_id = v_uid and m.status = 'active';
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001'; -- non-member, former member or unknown trip: one generic answer
  end if;
  if p_write then
    -- 2. Lock order (same as member management and archive, which lock the trip row FOR UPDATE and then touch members):
    -- trip row FIRST, then the membership row. FOR SHARE conflicts with their FOR UPDATE, so a removal, role change or archive that is
    -- in flight finishes before we look again. Concurrent planning writes share the lock and do not block each other.
    select t.status into v_status from public.trips t where t.id = p_trip_id for share;
    -- 3. Re-validate membership and role UNDER the lock (read committed: a fresh snapshot per statement).
    select m.* into v_member
      from public.trip_members m
     where m.trip_id = p_trip_id and m.user_id = v_uid and m.status = 'active';
    if not found or v_status is null then
      raise exception 'trip_not_found' using errcode = 'P0001';
    end if;
    if v_status = 'archived' then
      raise exception 'trip_archived' using errcode = 'P0001'; -- only members learn that a trip is archived
    end if;
  end if;
  return v_member;
end;
$$;
revoke all on function public.plan_context(uuid, boolean) from public, anon, authenticated;

create table public.trip_activities (
  id                   uuid primary key default gen_random_uuid(),
  trip_id              uuid not null references public.trips (id) on delete cascade,
  title                text not null constraint trip_activities_title_length check (char_length(title) between 1 and 120 and title = btrim(title)),
  activity_date        date not null,
  start_time           time,
  end_time             time,
  location             text constraint trip_activities_location_length check (location is null or char_length(location) between 1 and 200),
  address              text constraint trip_activities_address_length check (address is null or char_length(address) between 1 and 300),
  lat                  double precision constraint trip_activities_lat_range check (lat is null or lat between -90 and 90),
  lng                  double precision constraint trip_activities_lng_range check (lng is null or lng between -180 and 180),
  notes                text constraint trip_activities_notes_length check (notes is null or char_length(notes) between 1 and 2000),
  estimated_cost_minor bigint constraint trip_activities_cost_range check (estimated_cost_minor is null or estimated_cost_minor between 0 and 1000000000000),
  completed            boolean not null default false,
  sort_order           int not null default 0,
  created_by           uuid not null references public.profiles (id),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  version              int not null default 1 constraint trip_activities_version_positive check (version >= 1),
  constraint trip_activities_time_order check (start_time is null or end_time is null or end_time >= start_time),
  constraint trip_activities_coords_pair check ((lat is null) = (lng is null)),
  constraint trip_activities_id_trip_unique unique (id, trip_id)
);
create index trip_activities_trip_day_idx on public.trip_activities (trip_id, activity_date, sort_order, created_at);
create trigger trip_activities_set_updated_at before update on public.trip_activities
  for each row execute function public.set_updated_at();

alter table public.trip_activities enable row level security;
create policy trip_activities_select_members on public.trip_activities for select to authenticated using (public.is_trip_member(trip_id));
revoke all on public.trip_activities from public, anon, authenticated;
grant select on public.trip_activities to authenticated;

create function public.add_activity(
  p_trip_id uuid, p_title text, p_activity_date date,
  p_start_time time default null, p_end_time time default null,
  p_location text default null, p_address text default null,
  p_lat double precision default null, p_lng double precision default null,
  p_notes text default null, p_estimated_cost_minor bigint default null
)
returns public.trip_activities
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.trip_activities;
  v_next int;
begin
  perform public.plan_context(p_trip_id, true);
  if p_activity_date is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_act:' || p_trip_id::text, 0));
  if (select count(*) from public.trip_activities a where a.trip_id = p_trip_id) >= 500 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  select coalesce(max(a.sort_order), -1) + 1 into v_next
    from public.trip_activities a where a.trip_id = p_trip_id and a.activity_date = p_activity_date;
  insert into public.trip_activities (trip_id, title, activity_date, start_time, end_time, location, address, lat, lng, notes,
                                      estimated_cost_minor, sort_order, created_by)
  values (p_trip_id, btrim(p_title), p_activity_date, p_start_time, p_end_time, nullif(btrim(p_location), ''), nullif(btrim(p_address), ''),
          p_lat, p_lng, nullif(btrim(p_notes), ''), p_estimated_cost_minor, v_next, v_uid)
  returning * into v_row;
  return v_row;
end;
$$;

create function public.update_activity(
  p_trip_id uuid, p_activity_id uuid, p_expected_version int,
  p_title text, p_activity_date date,
  p_start_time time default null, p_end_time time default null,
  p_location text default null, p_address text default null,
  p_lat double precision default null, p_lng double precision default null,
  p_notes text default null, p_estimated_cost_minor bigint default null
)
returns public.trip_activities
language plpgsql security definer set search_path = ''
as $$
declare
  v_old public.trip_activities;
  v_row public.trip_activities;
  v_next int;
begin
  perform public.plan_context(p_trip_id, true);
  if p_activity_date is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_act:' || p_trip_id::text, 0));
  select * into v_old from public.trip_activities a where a.id = p_activity_id and a.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_old.version is distinct from p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001', detail = v_old.version::text;
  end if;
  v_next := v_old.sort_order;
  if p_activity_date <> v_old.activity_date then
    select coalesce(max(a.sort_order), -1) + 1 into v_next
      from public.trip_activities a where a.trip_id = p_trip_id and a.activity_date = p_activity_date;
  end if;
  update public.trip_activities
     set title = btrim(p_title), activity_date = p_activity_date, start_time = p_start_time, end_time = p_end_time,
         location = nullif(btrim(p_location), ''), address = nullif(btrim(p_address), ''), lat = p_lat, lng = p_lng,
         notes = nullif(btrim(p_notes), ''), estimated_cost_minor = p_estimated_cost_minor, sort_order = v_next,
         version = version + 1
   where id = p_activity_id
  returning * into v_row;
  return v_row;
end;
$$;

create function public.delete_activity(p_trip_id uuid, p_activity_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.trip_activities;
begin
  select * into v_row from public.trip_activities a where a.id = p_activity_id and a.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_row.created_by <> v_ctx.user_id and v_ctx.role <> 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  delete from public.trip_activities where id = p_activity_id;
  return true;
end;
$$;

create function public.set_activity_completed(p_trip_id uuid, p_activity_id uuid, p_completed boolean)
returns public.trip_activities
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.trip_activities;
begin
  perform public.plan_context(p_trip_id, true);
  if p_completed is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  update public.trip_activities
     set completed = p_completed, version = case when completed is distinct from p_completed then version + 1 else version end
   where id = p_activity_id and trip_id = p_trip_id
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- p_ordered_ids must be EXACTLY the ids of that trip's activities on p_activity_date (no more, no fewer, no duplicates).
create function public.reorder_activities(p_trip_id uuid, p_activity_date date, p_ordered_ids uuid[])
returns setof public.trip_activities
language plpgsql security definer set search_path = ''
as $$
declare
  v_current uuid[];
begin
  perform public.plan_context(p_trip_id, true);
  if p_activity_date is null or p_ordered_ids is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_act:' || p_trip_id::text, 0));
  select coalesce(array_agg(a.id order by a.id), '{}') into v_current
    from public.trip_activities a where a.trip_id = p_trip_id and a.activity_date = p_activity_date;
  if cardinality(p_ordered_ids) <> cardinality(v_current)
     or (select coalesce(array_agg(x order by x), '{}') from unnest(p_ordered_ids) x) is distinct from v_current then
    raise exception 'reorder_mismatch' using errcode = 'P0001';
  end if;
  update public.trip_activities a set sort_order = o.ord - 1
    from unnest(p_ordered_ids) with ordinality as o(id, ord)
   where a.id = o.id and a.trip_id = p_trip_id and a.sort_order is distinct from o.ord - 1;
  return query select * from public.trip_activities a
    where a.trip_id = p_trip_id and a.activity_date = p_activity_date order by a.sort_order, a.created_at;
end;
$$;

revoke all on function public.add_activity(uuid, text, date, time, time, text, text, double precision, double precision, text, bigint) from public, anon;
revoke all on function public.update_activity(uuid, uuid, int, text, date, time, time, text, text, double precision, double precision, text, bigint) from public, anon;
revoke all on function public.delete_activity(uuid, uuid) from public, anon;
revoke all on function public.set_activity_completed(uuid, uuid, boolean) from public, anon;
revoke all on function public.reorder_activities(uuid, date, uuid[]) from public, anon;
grant execute on function public.add_activity(uuid, text, date, time, time, text, text, double precision, double precision, text, bigint) to authenticated;
grant execute on function public.update_activity(uuid, uuid, int, text, date, time, time, text, text, double precision, double precision, text, bigint) to authenticated;
grant execute on function public.delete_activity(uuid, uuid) to authenticated;
grant execute on function public.set_activity_completed(uuid, uuid, boolean) to authenticated;
grant execute on function public.reorder_activities(uuid, date, uuid[]) to authenticated;
