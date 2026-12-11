-- Migration #23 (M9.2): packing lists (LOCAL ONLY until approved; forward-only). Requires 20261210200000 (plan_context).
--
--   * public.personal_packing_items: PRIVATE to one person. Visible ONLY to its owner while the owner is still an active member
--       (RLS + every RPC). Admins and other members can NOT see or touch them. Former members lose access.
--   * public.shared_packing_items: visible to every active member; anyone active may add/edit/tick; delete = creator or admin.
--       assigned_member_id must be a member of the SAME trip (composite FK) and ACTIVE at assignment time (checked in the RPC).
--   * template_key: stable id of a starter-template item (e.g. 'beach.sunscreen'). A partial unique index makes apply_packing_template
--       idempotent: re-applying never duplicates; it never runs automatically. (Deleting a template item and re-applying restores it.)
--   * Nothing here touches expenses, balances or repayments.
-- Errors: not_authenticated (28000), trip_not_found, trip_archived, not_found, version_conflict, not_allowed, invalid_assignee,
--   invalid_template, limit_reached (300 items per list), invalid_request; bad field values raise check_violation (23514).

create table public.personal_packing_items (
  id           uuid primary key default gen_random_uuid(),
  trip_id      uuid not null references public.trips (id) on delete cascade,
  user_id      uuid not null references public.profiles (id),
  name         text not null constraint personal_packing_name_length check (char_length(name) between 1 and 80 and name = btrim(name)),
  quantity     int not null default 1 constraint personal_packing_quantity_range check (quantity between 1 and 999),
  category     text constraint personal_packing_category_length check (category is null or char_length(category) between 1 and 40),
  packed       boolean not null default false,
  sort_order   int not null default 0,
  template_key text constraint personal_packing_template_key_format check (template_key is null or template_key ~ '^[a-z]+\.[a-z0-9_]{1,40}$'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index personal_packing_owner_idx on public.personal_packing_items (trip_id, user_id, sort_order, created_at);
create unique index personal_packing_template_unique on public.personal_packing_items (trip_id, user_id, template_key) where template_key is not null;
create trigger personal_packing_set_updated_at before update on public.personal_packing_items
  for each row execute function public.set_updated_at();

create table public.shared_packing_items (
  id                 uuid primary key default gen_random_uuid(),
  trip_id            uuid not null references public.trips (id) on delete cascade,
  name               text not null constraint shared_packing_name_length check (char_length(name) between 1 and 80 and name = btrim(name)),
  quantity           int not null default 1 constraint shared_packing_quantity_range check (quantity between 1 and 999),
  category           text constraint shared_packing_category_length check (category is null or char_length(category) between 1 and 40),
  packed             boolean not null default false,
  assigned_member_id uuid,
  sort_order         int not null default 0,
  template_key       text constraint shared_packing_template_key_format check (template_key is null or template_key ~ '^[a-z]+\.[a-z0-9_]{1,40}$'),
  created_by         uuid not null references public.profiles (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  version            int not null default 1 constraint shared_packing_version_positive check (version >= 1),
  constraint shared_packing_assignee_same_trip foreign key (assigned_member_id, trip_id) references public.trip_members (id, trip_id)
);
create index shared_packing_trip_idx on public.shared_packing_items (trip_id, sort_order, created_at);
create unique index shared_packing_template_unique on public.shared_packing_items (trip_id, template_key) where template_key is not null;
create trigger shared_packing_set_updated_at before update on public.shared_packing_items
  for each row execute function public.set_updated_at();

alter table public.personal_packing_items enable row level security;
alter table public.shared_packing_items enable row level security;
create policy personal_packing_select_owner on public.personal_packing_items for select to authenticated
  using (user_id = (select auth.uid()) and public.is_trip_member(trip_id));
create policy shared_packing_select_members on public.shared_packing_items for select to authenticated
  using (public.is_trip_member(trip_id));
revoke all on public.personal_packing_items, public.shared_packing_items from public, anon, authenticated;
grant select on public.personal_packing_items, public.shared_packing_items to authenticated;

-- ---- personal ---------------------------------------------------------------------------------------------------------
create function public.add_personal_packing_item(p_trip_id uuid, p_name text, p_quantity int default 1, p_category text default null)
returns public.personal_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.personal_packing_items;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_pp:' || p_trip_id::text || v_ctx.user_id::text, 0));
  if (select count(*) from public.personal_packing_items i where i.trip_id = p_trip_id and i.user_id = v_ctx.user_id) >= 300 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.personal_packing_items (trip_id, user_id, name, quantity, category, sort_order)
  values (p_trip_id, v_ctx.user_id, btrim(p_name), coalesce(p_quantity, 1), nullif(btrim(p_category), ''),
          (select coalesce(max(i.sort_order), -1) + 1 from public.personal_packing_items i where i.trip_id = p_trip_id and i.user_id = v_ctx.user_id))
  returning * into v_row;
  return v_row;
end;
$$;

create function public.update_personal_packing_item(p_trip_id uuid, p_item_id uuid, p_name text, p_quantity int default 1, p_category text default null)
returns public.personal_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.personal_packing_items;
begin
  update public.personal_packing_items
     set name = btrim(p_name), quantity = coalesce(p_quantity, 1), category = nullif(btrim(p_category), '')
   where id = p_item_id and trip_id = p_trip_id and user_id = v_ctx.user_id
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

create function public.set_personal_packing_packed(p_trip_id uuid, p_item_id uuid, p_packed boolean)
returns public.personal_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.personal_packing_items;
begin
  if p_packed is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  update public.personal_packing_items set packed = p_packed
   where id = p_item_id and trip_id = p_trip_id and user_id = v_ctx.user_id
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

create function public.delete_personal_packing_item(p_trip_id uuid, p_item_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
begin
  delete from public.personal_packing_items where id = p_item_id and trip_id = p_trip_id and user_id = v_ctx.user_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return true;
end;
$$;

-- ---- shared -----------------------------------------------------------------------------------------------------------
create function public.plan_check_assignee(p_trip_id uuid, p_member_id uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_member_id is not null and not exists (
    select 1 from public.trip_members m where m.id = p_member_id and m.trip_id = p_trip_id and m.status = 'active'
  ) then
    raise exception 'invalid_assignee' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function public.plan_check_assignee(uuid, uuid) from public, anon, authenticated;

create function public.add_shared_packing_item(p_trip_id uuid, p_name text, p_quantity int default 1, p_category text default null, p_assigned_member_id uuid default null)
returns public.shared_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.shared_packing_items;
begin
  perform public.plan_check_assignee(p_trip_id, p_assigned_member_id);
  perform pg_advisory_xact_lock(hashtextextended('plan_sp:' || p_trip_id::text, 0));
  if (select count(*) from public.shared_packing_items i where i.trip_id = p_trip_id) >= 300 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.shared_packing_items (trip_id, name, quantity, category, assigned_member_id, sort_order, created_by)
  values (p_trip_id, btrim(p_name), coalesce(p_quantity, 1), nullif(btrim(p_category), ''), p_assigned_member_id,
          (select coalesce(max(i.sort_order), -1) + 1 from public.shared_packing_items i where i.trip_id = p_trip_id), v_ctx.user_id)
  returning * into v_row;
  return v_row;
end;
$$;

-- Full replace of the editable fields; p_assigned_member_id null = unassigned. An assignee who has since left may be KEPT
-- (unchanged id) but a different non-active member is refused.
create function public.update_shared_packing_item(p_trip_id uuid, p_item_id uuid, p_expected_version int, p_name text,
  p_quantity int default 1, p_category text default null, p_assigned_member_id uuid default null)
returns public.shared_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_old public.shared_packing_items;
  v_row public.shared_packing_items;
begin
  perform public.plan_context(p_trip_id, true);
  select * into v_old from public.shared_packing_items i where i.id = p_item_id and i.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_old.version is distinct from p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001', detail = v_old.version::text;
  end if;
  if p_assigned_member_id is distinct from v_old.assigned_member_id then
    perform public.plan_check_assignee(p_trip_id, p_assigned_member_id);
  end if;
  update public.shared_packing_items
     set name = btrim(p_name), quantity = coalesce(p_quantity, 1), category = nullif(btrim(p_category), ''),
         assigned_member_id = p_assigned_member_id, version = version + 1
   where id = p_item_id
  returning * into v_row;
  return v_row;
end;
$$;

create function public.set_shared_packing_packed(p_trip_id uuid, p_item_id uuid, p_packed boolean)
returns public.shared_packing_items
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.shared_packing_items;
begin
  perform public.plan_context(p_trip_id, true);
  if p_packed is null then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  update public.shared_packing_items
     set packed = p_packed, version = case when packed is distinct from p_packed then version + 1 else version end
   where id = p_item_id and trip_id = p_trip_id
  returning * into v_row;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

create function public.delete_shared_packing_item(p_trip_id uuid, p_item_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.shared_packing_items;
begin
  select * into v_row from public.shared_packing_items i where i.id = p_item_id and i.trip_id = p_trip_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_row.created_by <> v_ctx.user_id and v_ctx.role <> 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  delete from public.shared_packing_items where id = p_item_id;
  return true;
end;
$$;

-- ---- templates --------------------------------------------------------------------------------------------------------
-- p_items: JSON array of {"key": "beach.sunscreen", "name": "...", "quantity": 1, "category": "..."} (the app sends the starter
-- template from @tripmate/core). Every key must start with "<p_template_key>." Items whose key already exists for this owner
-- (personal) / trip (shared) are skipped. Returns the number of items inserted.
create function public.apply_packing_template(p_trip_id uuid, p_scope text, p_template_key text, p_items jsonb)
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_n int;
  v_existing int;
begin
  if p_scope is null or p_scope not in ('personal', 'shared') or p_template_key is null -- a NULL scope must never fall through to the shared branch
     or p_template_key not in ('general', 'beach', 'trekking', 'international') then
    raise exception 'invalid_template' using errcode = 'P0001';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 60 then
    raise exception 'invalid_template' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e) <> 'object' or (e ->> 'key') is null
             or (e ->> 'key') not like p_template_key || '.%') then
    raise exception 'invalid_template' using errcode = 'P0001';
  end if;
  if p_scope = 'personal' then
    perform pg_advisory_xact_lock(hashtextextended('plan_pp:' || p_trip_id::text || v_ctx.user_id::text, 0));
    select count(*) into v_existing from public.personal_packing_items i where i.trip_id = p_trip_id and i.user_id = v_ctx.user_id;
    with ins as (
      insert into public.personal_packing_items (trip_id, user_id, name, quantity, category, template_key, sort_order)
      select p_trip_id, v_ctx.user_id, btrim(e.v ->> 'name'), coalesce((e.v ->> 'quantity')::int, 1), nullif(btrim(e.v ->> 'category'), ''), e.v ->> 'key', v_existing + e.ord::int
        from jsonb_array_elements(p_items) with ordinality as e(v, ord)
      on conflict (trip_id, user_id, template_key) where template_key is not null do nothing
      returning 1)
    select count(*) into v_n from ins;
    if v_existing + v_n > 300 then
      raise exception 'limit_reached' using errcode = 'P0001';
    end if;
  else
    perform pg_advisory_xact_lock(hashtextextended('plan_sp:' || p_trip_id::text, 0));
    select count(*) into v_existing from public.shared_packing_items i where i.trip_id = p_trip_id;
    with ins as (
      insert into public.shared_packing_items (trip_id, name, quantity, category, template_key, sort_order, created_by)
      select p_trip_id, btrim(e.v ->> 'name'), coalesce((e.v ->> 'quantity')::int, 1), nullif(btrim(e.v ->> 'category'), ''), e.v ->> 'key', v_existing + e.ord::int, v_ctx.user_id
        from jsonb_array_elements(p_items) with ordinality as e(v, ord)
      on conflict (trip_id, template_key) where template_key is not null do nothing
      returning 1)
    select count(*) into v_n from ins;
    if v_existing + v_n > 300 then
      raise exception 'limit_reached' using errcode = 'P0001';
    end if;
  end if;
  return v_n;
end;
$$;

revoke all on function public.add_personal_packing_item(uuid, text, int, text) from public, anon;
revoke all on function public.update_personal_packing_item(uuid, uuid, text, int, text) from public, anon;
revoke all on function public.set_personal_packing_packed(uuid, uuid, boolean) from public, anon;
revoke all on function public.delete_personal_packing_item(uuid, uuid) from public, anon;
revoke all on function public.add_shared_packing_item(uuid, text, int, text, uuid) from public, anon;
revoke all on function public.update_shared_packing_item(uuid, uuid, int, text, int, text, uuid) from public, anon;
revoke all on function public.set_shared_packing_packed(uuid, uuid, boolean) from public, anon;
revoke all on function public.delete_shared_packing_item(uuid, uuid) from public, anon;
revoke all on function public.apply_packing_template(uuid, text, text, jsonb) from public, anon;
grant execute on function public.add_personal_packing_item(uuid, text, int, text) to authenticated;
grant execute on function public.update_personal_packing_item(uuid, uuid, text, int, text) to authenticated;
grant execute on function public.set_personal_packing_packed(uuid, uuid, boolean) to authenticated;
grant execute on function public.delete_personal_packing_item(uuid, uuid) to authenticated;
grant execute on function public.add_shared_packing_item(uuid, text, int, text, uuid) to authenticated;
grant execute on function public.update_shared_packing_item(uuid, uuid, int, text, int, text, uuid) to authenticated;
grant execute on function public.set_shared_packing_packed(uuid, uuid, boolean) to authenticated;
grant execute on function public.delete_shared_packing_item(uuid, uuid) to authenticated;
grant execute on function public.apply_packing_template(uuid, text, text, jsonb) to authenticated;
