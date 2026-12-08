-- Migration #19: trip cover selection (LOCAL ONLY until approved; forward-only; does not touch migrations 1-18).
--
--   * trips.cover_key: the chosen bundled cover photo, or NULL = "automatic" (the app picks a stable default). Existing trips stay NULL.
--   * trip_cover_catalogue: the allowed keys (the slugs of apps/app/assets/photos/credits.json). A foreign key restricts
--     trips.cover_key to it, so a new bundled photo needs only an insert here. Read-only to signed-in users; no write grants.
--   * create_trip gains p_cover_key (default null = automatic).
--   * update_trip gains p_cover_key and p_cover_set (default false):
--       p_cover_set = false  -> the cover is left UNCHANGED (p_cover_key is ignored); existing callers keep working.
--       p_cover_set = true   -> the cover becomes p_cover_key; null means "back to automatic".
--   * Both functions are dropped and recreated (no ambiguous overloads). Authorization, locking, archived and version checks,
--     security definer and empty search_path are exactly as before. An unknown key raises invalid_cover.

create table public.trip_cover_catalogue (
  key text primary key check (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(key) <= 40)
);
comment on table public.trip_cover_catalogue is 'Allowed trip cover keys (bundled photo slugs). Read-only to the app.';

insert into public.trip_cover_catalogue (key) values
  ('beach-1'),
  ('beach-2'),
  ('beach-3'),
  ('beach-4'),
  ('beach-5'),
  ('palms-1'),
  ('palms-2'),
  ('cliffs-1'),
  ('cliffs-2'),
  ('island-1'),
  ('island-2'),
  ('mountain-1'),
  ('mountain-2'),
  ('mountain-3'),
  ('snow-1'),
  ('snow-2'),
  ('forest-1'),
  ('forest-2'),
  ('waterfall-1'),
  ('waterfall-2'),
  ('lake-1'),
  ('lake-2'),
  ('lake-3'),
  ('countryside-1'),
  ('countryside-2'),
  ('plantation-1'),
  ('plantation-2'),
  ('road-1'),
  ('road-2'),
  ('desert-1'),
  ('desert-2'),
  ('heritage-1'),
  ('heritage-2'),
  ('heritage-3'),
  ('city-1'),
  ('city-2'),
  ('city-3'),
  ('camping-1'),
  ('camping-2');

alter table public.trip_cover_catalogue enable row level security;
create policy trip_cover_catalogue_read on public.trip_cover_catalogue for select to authenticated using (true);
revoke all on public.trip_cover_catalogue from public, anon, authenticated;
grant select on public.trip_cover_catalogue to authenticated;

alter table public.trips
  add column cover_key text references public.trip_cover_catalogue (key) on update cascade on delete set null;
comment on column public.trips.cover_key is 'Chosen cover photo key, or NULL for the automatic default.';

drop function public.create_trip(text, text, date, date, text, bigint, text);
drop function public.update_trip(uuid, int, text, text, date, date, text, bigint);

create function public.create_trip(
  p_name         text,
  p_destination  text,
  p_start_date   date,
  p_end_date     date,
  p_description  text   default null,
  p_budget_minor bigint default null,
  p_currency     text   default 'INR',
  p_cover_key    text   default null
)
returns public.trips
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_name text;
  v_trip public.trips;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select p.display_name into v_name
    from public.profiles p
   where p.id = v_uid and p.deleted_at is null;
  if v_name is null then
    raise exception 'profile_missing' using errcode = 'P0001';
  end if;

  if p_cover_key is not null and not exists (select 1 from public.trip_cover_catalogue c where c.key = p_cover_key) then
    raise exception 'invalid_cover' using errcode = 'P0001';
  end if;

  insert into public.trips (name, destination, start_date, end_date, description, budget_minor, currency, cover_key, created_by)
  values (
    btrim(p_name),
    btrim(p_destination),
    p_start_date,
    p_end_date,
    nullif(btrim(p_description), ''),
    p_budget_minor,
    coalesce(p_currency, 'INR'),
    p_cover_key,
    v_uid
  )
  returning * into v_trip;

  insert into public.trip_members (trip_id, user_id, display_name, role)
  values (v_trip.id, v_uid, v_name, 'admin');

  return v_trip;
end;
$$;

revoke all on function public.create_trip(text, text, date, date, text, bigint, text, text) from public, anon;
grant execute on function public.create_trip(text, text, date, date, text, bigint, text, text) to authenticated;

create function public.update_trip(
  p_trip_id          uuid,
  p_expected_version int,
  p_name             text,
  p_destination      text,
  p_start_date       date,
  p_end_date         date,
  p_description      text   default null,
  p_budget_minor     bigint default null,
  p_cover_key        text   default null,
  p_cover_set        boolean default false
)
returns public.trips
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid         uuid := (select auth.uid());
  v_role        text;
  v_trip        public.trips;
  v_name        text := btrim(p_name);
  v_destination text := btrim(p_destination);
  v_description text := nullif(btrim(p_description), '');
  v_set_cover   boolean := coalesce(p_cover_set, false);
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  v_role := public.trip_role_of(p_trip_id, v_uid);
  if v_role is null then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;

  if v_role <> 'admin' then
    raise exception 'not_admin' using errcode = 'P0001';
  end if;

  select * into v_trip from public.trips where id = p_trip_id for update;
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;

  if v_trip.status = 'archived' then
    raise exception 'trip_archived' using errcode = 'P0001';
  end if;

  if v_trip.version is distinct from p_expected_version then
    raise exception 'version_conflict' using errcode = 'P0001', detail = v_trip.version::text;
  end if;

  if v_set_cover and p_cover_key is not null
     and not exists (select 1 from public.trip_cover_catalogue c where c.key = p_cover_key) then
    raise exception 'invalid_cover' using errcode = 'P0001';
  end if;

  if v_trip.name = v_name
     and v_trip.destination = v_destination
     and v_trip.start_date = p_start_date
     and v_trip.end_date = p_end_date
     and v_trip.description is not distinct from v_description
     and v_trip.budget_minor is not distinct from p_budget_minor
     and (not v_set_cover or v_trip.cover_key is not distinct from p_cover_key) then
    return v_trip;
  end if;

  update public.trips
     set name = v_name,
         destination = v_destination,
         start_date = p_start_date,
         end_date = p_end_date,
         description = v_description,
         budget_minor = p_budget_minor,
         cover_key = case when v_set_cover then p_cover_key else cover_key end
   where id = p_trip_id
     and version = p_expected_version
  returning * into v_trip;
  if not found then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  return v_trip;
end;
$$;

revoke all on function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean) from public, anon;
grant execute on function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean) to authenticated;
