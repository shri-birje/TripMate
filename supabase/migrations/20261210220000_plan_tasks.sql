-- Migration #24 (M9.3): travel tasks (LOCAL ONLY until approved; forward-only). Requires 20261210200000, 20261210210000 (plan_check_assignee).
--
--   * public.trip_tasks: to-dos for the group. Read = any ACTIVE member. Create/edit/complete = any active member; delete = creator or admin.
--   * assigned_member_id: same-trip member (composite FK), ACTIVE at assignment. If the assignee later leaves, the row and history are
--     kept; the read model joins trip_members so the app can show "Former member" (status left/removed).
--   * Planning records create no expenses/bookings. due_date is a plain date (no timezone).
-- Errors: not_authenticated (28000), trip_not_found, trip_archived, not_found, version_conflict, not_allowed, invalid_assignee,
--   limit_reached (500 per trip), invalid_request; bad field values raise check_violation (23514).

create table public.trip_tasks (
  id                 uuid primary key default gen_random_uuid(),
  trip_id            uuid not null references public.trips (id) on delete cascade,
  title              text not null constraint trip_tasks_title_length check (char_length(title) between 1 and 120 and title = btrim(title)),
  description        text constraint trip_tasks_description_length check (description is null or char_length(description) between 1 and 1000),
  assigned_member_id uuid,
  due_date           date,
  completed          boolean not null default false,
  completed_at       timestamptz,
  created_by         uuid not null references public.profiles (id),
  created_at         timestamptz not null default now(),
  updated_by         uuid references public.profiles (id),
  updated_at         timestamptz not null default now(),
  version            int not null default 1 constraint trip_tasks_version_positive check (version >= 1),
  constraint trip_tasks_completed_pair check (completed = (completed_at is not null)),
  constraint trip_tasks_assignee_same_trip foreign key (assigned_member_id, trip_id) references public.trip_members (id, trip_id)
);
create index trip_tasks_trip_idx on public.trip_tasks (trip_id, completed, due_date, created_at);
create trigger trip_tasks_set_updated_at before update on public.trip_tasks
  for each row execute function public.set_updated_at();

alter table public.trip_tasks enable row level security;
create policy trip_tasks_select_members on public.trip_tasks for select to authenticated using (public.is_trip_member(trip_id));
revoke all on public.trip_tasks from public, anon, authenticated;
grant select on public.trip_tasks to authenticated;

create function public.add_task(p_trip_id uuid, p_title text, p_description text default null, p_assigned_member_id uuid default null, p_due_date date default null)
returns public.trip_tasks
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.trip_tasks;
begin
  perform public.plan_check_assignee(p_trip_id, p_assigned_member_id);
  perform pg_advisory_xact_lock(hashtextextended('plan_task:' || p_trip_id::text, 0));
  if (select count(*) from public.trip_tasks t where t.trip_id = p_trip_id) >= 500 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.trip_tasks (trip_id, title, description, assigned_member_id, due_date, created_by, updated_by)
  values (p_trip_id, btrim(p_title), nullif(btrim(p_description), ''), p_assigned_member_id, p_due_date, v_ctx.user_id, v_ctx.user_id)
  returning * into v_row;
  return v_row;
end;
$$;

create function public.update_task(p_trip_id uuid, p_task_id uuid, p_expected_version int, p_title text,
  p_description text default null, p_assigned_member_id uuid default null, p_due_date date default null)
returns public.trip_tasks
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_old public.trip_tasks;
  v_row public.trip_tasks;
begin
  select * into v_old from public.trip_tasks t where t.id = p_task_id and t.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_old.version is distinct from p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001', detail = v_old.version::text;
  end if;
  if p_assigned_member_id is distinct from v_old.assigned_member_id then
    perform public.plan_check_assignee(p_trip_id, p_assigned_member_id);
  end if;
  update public.trip_tasks
     set title = btrim(p_title), description = nullif(btrim(p_description), ''), assigned_member_id = p_assigned_member_id,
         due_date = p_due_date, updated_by = v_ctx.user_id, version = version + 1
   where id = p_task_id
  returning * into v_row;
  return v_row;
end;
$$;

create function public.set_task_completed(p_trip_id uuid, p_task_id uuid, p_completed boolean)
returns public.trip_tasks
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.trip_tasks;
begin
  if p_completed is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  update public.trip_tasks
     set completed = p_completed,
         completed_at = case when p_completed then coalesce(completed_at, now()) else null end,
         updated_by = case when completed is distinct from p_completed then v_ctx.user_id else updated_by end,
         version = case when completed is distinct from p_completed then version + 1 else version end
   where id = p_task_id and trip_id = p_trip_id
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

create function public.delete_task(p_trip_id uuid, p_task_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.trip_tasks;
begin
  select * into v_row from public.trip_tasks t where t.id = p_task_id and t.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_row.created_by <> v_ctx.user_id and v_ctx.role <> 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  delete from public.trip_tasks where id = p_task_id;
  return true;
end;
$$;

revoke all on function public.add_task(uuid, text, text, uuid, date) from public, anon;
revoke all on function public.update_task(uuid, uuid, int, text, text, uuid, date) from public, anon;
revoke all on function public.set_task_completed(uuid, uuid, boolean) from public, anon;
revoke all on function public.delete_task(uuid, uuid) from public, anon;
grant execute on function public.add_task(uuid, text, text, uuid, date) to authenticated;
grant execute on function public.update_task(uuid, uuid, int, text, text, uuid, date) to authenticated;
grant execute on function public.set_task_completed(uuid, uuid, boolean) to authenticated;
grant execute on function public.delete_task(uuid, uuid) to authenticated;
