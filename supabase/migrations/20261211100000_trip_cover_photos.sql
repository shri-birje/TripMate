-- Migration #27: custom trip cover photographs (forward-only; does not touch migrations 1-26; apply only after approval).
--
--   * A PRIVATE Storage bucket "trip-covers" (JPEG only, 1 MB), object path "<trip id>/<uuid>.jpg". Never public: pictures are shown through
--     short-lived signed URLs.
--   * Storage policies:
--       read    any ACTIVE member of that trip (former members and strangers cannot), archived trips included (viewing is allowed);
--       insert  an ACTIVE ADMIN of that trip, only while the trip is not archived, and only while the trip's folder holds fewer than 4 files
--               (normally 1, briefly 2 while one is replaced: a rogue administrator cannot fill the free-tier storage);
--       delete  the same;
--       update  nobody (every upload has a new unique name; objects are never overwritten).
--   * trips.cover_image_path (a column since migration 1, never used) must be empty or exactly "<this trip's id>/<uuid>.jpg": a trip can only
--     point at a file in its own folder.
--   * set_trip_cover_photo(trip, path-or-null): the ONLY way to change it. Active administrator, trip not archived, the file must exist in the
--     trip's own folder (so a made-up or cross-trip path is refused). Returns the PREVIOUS path so the app can delete the replaced file.
--     Nothing else about the trip changes; existing covers (cover_key) are untouched and stay the fallback when there is no custom photo.
--   * No client may write trips directly (unchanged); no existing table, grant or policy is changed.

do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Supabase Storage is not available in this database; apply this migration to the Supabase project.';
  end if;
end $$;

-- A pre-existing permissive policy that could silently grant access to this bucket would defeat the rules below (permissive policies are OR-ed).
do $$
declare
  v_names text;
begin
  select string_agg(p.policyname, ', ') into v_names
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'PERMISSIVE'
     and p.policyname not like 'trip\_covers\_%'
     and ((coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) !~ 'bucket_id'
          or (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~ 'trip-covers');
  if v_names is not null and v_names !~ '^(avatars_[a-z_]+)(, avatars_[a-z_]+)*$' then
    raise exception 'Another Storage policy could grant access to the trip-covers bucket: %. Review it before applying this migration.', v_names;
  end if;
end $$;

-- 1. The bucket (private, one allowed type, small)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trip-covers', 'trip-covers', false, 1048576, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 1048576, allowed_mime_types = array['image/jpeg'];

-- 2. Helpers the storage policies call (they run as the signed-in role, so they must be executable by it; they only answer yes/no about the caller)
create or replace function public.trip_cover_folder_trip(p_folder text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p_folder ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_folder::uuid end;
$$;

create or replace function public.trip_cover_can_read(p_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_trip_id is not null and public.trip_role_of(p_trip_id, (select auth.uid())) is not null;
$$;

create or replace function public.trip_cover_can_write(p_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_trip_id is not null
     and public.trip_role_of(p_trip_id, (select auth.uid())) = 'admin'
     and exists (select 1 from public.trips t where t.id = p_trip_id and t.status = 'active');
$$;

create or replace function public.trip_cover_can_upload(p_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_trip_id is not null
     and public.trip_role_of(p_trip_id, (select auth.uid())) = 'admin'
     and exists (select 1 from public.trips t where t.id = p_trip_id and t.status = 'active')
     and (select count(*) from storage.objects o where o.bucket_id = 'trip-covers' and o.name like p_trip_id::text || '/%') < 4;
$$;

revoke all on function public.trip_cover_folder_trip(text) from public, anon;
revoke all on function public.trip_cover_can_read(uuid) from public, anon;
revoke all on function public.trip_cover_can_write(uuid) from public, anon;
revoke all on function public.trip_cover_can_upload(uuid) from public, anon;
grant execute on function public.trip_cover_folder_trip(text) to authenticated;
grant execute on function public.trip_cover_can_read(uuid) to authenticated;
grant execute on function public.trip_cover_can_write(uuid) to authenticated;
grant execute on function public.trip_cover_can_upload(uuid) to authenticated;

-- 3. Storage policies on the bucket "trip-covers"
drop policy if exists trip_covers_select_member on storage.objects;
create policy trip_covers_select_member on storage.objects
  for select to authenticated
  using (bucket_id = 'trip-covers' and public.trip_cover_can_read(public.trip_cover_folder_trip((storage.foldername(name))[1])));

drop policy if exists trip_covers_insert_admin on storage.objects;
create policy trip_covers_insert_admin on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'trip-covers'
    and cardinality(storage.foldername(name)) = 1
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
    and public.trip_cover_can_upload(public.trip_cover_folder_trip((storage.foldername(name))[1]))
  );

drop policy if exists trip_covers_delete_admin on storage.objects;
create policy trip_covers_delete_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'trip-covers' and public.trip_cover_can_write(public.trip_cover_folder_trip((storage.foldername(name))[1])));

-- 4. trips.cover_image_path: empty, or exactly "<this trip's id>/<uuid>.jpg"
alter table public.trips drop constraint if exists trips_cover_image_path_own_folder;
alter table public.trips
  add constraint trips_cover_image_path_own_folder
  check (cover_image_path is null or cover_image_path ~ ('^' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'));

-- 5. set_trip_cover_photo(): the only way to set or clear the custom cover
create or replace function public.set_trip_cover_photo(p_trip_id uuid, p_path text)
returns table (previous_path text, cover_image_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_role text;
  v_trip public.trips;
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

  select * into v_trip from public.trips t where t.id = p_trip_id for update;
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;
  if v_trip.status = 'archived' then
    raise exception 'trip_archived' using errcode = 'P0001';
  end if;

  if p_path is not null then
    if p_path !~ ('^' || p_trip_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$') then
      raise exception 'invalid_cover_path' using errcode = 'P0001';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'trip-covers' and o.name = p_path) then
      raise exception 'cover_not_uploaded' using errcode = 'P0001';
    end if;
  end if;

  update public.trips t set cover_image_path = p_path where t.id = p_trip_id;
  return query select v_trip.cover_image_path, p_path;
end;
$$;

revoke all on function public.set_trip_cover_photo(uuid, text) from public, anon;
grant execute on function public.set_trip_cover_photo(uuid, text) to authenticated;

notify pgrst, 'reload schema';
