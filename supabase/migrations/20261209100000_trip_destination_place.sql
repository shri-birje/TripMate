-- Migration #20: optional destination place data (LOCAL ONLY until approved; forward-only; does not touch migrations 1-19).
--
--   * trips.destination_address: a readable one-line address of the chosen place (max 300 characters), or NULL.
--   * trips.destination_lat / destination_lng: the chosen place's coordinates, or NULL. Both set or both NULL.
--     They are stored for a future map / weather feature; nothing reads them yet.
--   * create_trip gains p_destination_address, p_destination_lat, p_destination_lng (default null = no place data).
--   * update_trip gains the same three plus p_destination_place_set (default false):
--       p_destination_place_set = false -> the three values are ignored and the place data is left UNCHANGED, EXCEPT that it is cleared when the
--                                          destination text itself changes (a place describes its destination text; an older client that edits the
--                                          text must not leave a stale address and coordinates behind). Existing callers keep working.
--       p_destination_place_set = true  -> the place data becomes the three values; nulls clear it.
--   * Both functions are dropped and recreated (no ambiguous overloads). Authorization, locking, archived and version checks,
--     security definer and empty search_path are exactly as before. Grants: authenticated may execute; anon/PUBLIC may not.

alter table public.trips
  add column destination_address text,
  add column destination_lat double precision,
  add column destination_lng double precision;

alter table public.trips
  add constraint trips_destination_address_length check (destination_address is null or char_length(destination_address) between 1 and 300),
  add constraint trips_destination_lat_range check (destination_lat is null or destination_lat between -90 and 90),
  add constraint trips_destination_lng_range check (destination_lng is null or destination_lng between -180 and 180),
  add constraint trips_destination_coords_pair check ((destination_lat is null) = (destination_lng is null));

comment on column public.trips.destination_address is 'Readable address of the chosen destination place, or NULL (free-typed destination).';
comment on column public.trips.destination_lat is 'Latitude of the chosen destination place (-90..90), or NULL. Set together with destination_lng.';
comment on column public.trips.destination_lng is 'Longitude of the chosen destination place (-180..180), or NULL. Set together with destination_lat.';

drop function public.create_trip(text, text, date, date, text, bigint, text, text);
drop function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean);

create function public.create_trip(
  p_name                text,
  p_destination         text,
  p_start_date          date,
  p_end_date            date,
  p_description         text   default null,
  p_budget_minor        bigint default null,
  p_currency            text   default 'INR',
  p_cover_key           text   default null,
  p_destination_address text   default null,
  p_destination_lat     double precision default null,
  p_destination_lng     double precision default null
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

  insert into public.trips (name, destination, start_date, end_date, description, budget_minor, currency, cover_key,
                            destination_address, destination_lat, destination_lng, created_by)
  values (
    btrim(p_name),
    btrim(p_destination),
    p_start_date,
    p_end_date,
    nullif(btrim(p_description), ''),
    p_budget_minor,
    coalesce(p_currency, 'INR'),
    p_cover_key,
    nullif(btrim(p_destination_address), ''),
    p_destination_lat,
    p_destination_lng,
    v_uid
  )
  returning * into v_trip;

  insert into public.trip_members (trip_id, user_id, display_name, role)
  values (v_trip.id, v_uid, v_name, 'admin');

  return v_trip;
end;
$$;

revoke all on function public.create_trip(text, text, date, date, text, bigint, text, text, text, double precision, double precision) from public, anon;
grant execute on function public.create_trip(text, text, date, date, text, bigint, text, text, text, double precision, double precision) to authenticated;

create function public.update_trip(
  p_trip_id               uuid,
  p_expected_version      int,
  p_name                  text,
  p_destination           text,
  p_start_date            date,
  p_end_date              date,
  p_description           text   default null,
  p_budget_minor          bigint default null,
  p_cover_key             text   default null,
  p_cover_set             boolean default false,
  p_destination_address   text   default null,
  p_destination_lat       double precision default null,
  p_destination_lng       double precision default null,
  p_destination_place_set boolean default false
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
  v_set_place   boolean := coalesce(p_destination_place_set, false);
  v_address     text := nullif(btrim(p_destination_address), '');
  v_drop_place  boolean;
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

  -- a caller that does not send place data but renames the destination: the stored place no longer describes it
  v_drop_place := not v_set_place and v_trip.destination is distinct from v_destination;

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
     and (not v_set_cover or v_trip.cover_key is not distinct from p_cover_key)
     and (not v_set_place
          or (v_trip.destination_address is not distinct from v_address
              and v_trip.destination_lat is not distinct from p_destination_lat
              and v_trip.destination_lng is not distinct from p_destination_lng)) then
    return v_trip;
  end if;

  update public.trips
     set name = v_name,
         destination = v_destination,
         start_date = p_start_date,
         end_date = p_end_date,
         description = v_description,
         budget_minor = p_budget_minor,
         cover_key = case when v_set_cover then p_cover_key else cover_key end,
         destination_address = case when v_set_place then v_address when v_drop_place then null else destination_address end,
         destination_lat = case when v_set_place then p_destination_lat when v_drop_place then null else destination_lat end,
         destination_lng = case when v_set_place then p_destination_lng when v_drop_place then null else destination_lng end
   where id = p_trip_id
     and version = p_expected_version
  returning * into v_trip;
  if not found then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;

  return v_trip;
end;
$$;

revoke all on function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean, text, double precision, double precision, boolean) from public, anon;
grant execute on function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean, text, double precision, double precision, boolean) to authenticated;

-- Let the API layer (PostgREST) see the new signatures at once instead of answering PGRST202 until its cache refreshes.
notify pgrst, 'reload schema';
