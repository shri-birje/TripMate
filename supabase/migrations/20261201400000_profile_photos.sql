-- TripMate migration 20261201400000 (#17): profile photos (M8; forward-only). See docs/PROFILE_PHOTO_PROPOSAL.md.
--
-- WHAT
--   * A PRIVATE Storage bucket "avatars" (JPEG only, 512 KB), object path "<user id>/<uuid>.jpg".
--   * Storage policies: a person writes, replaces and deletes ONLY inside their own folder; a photo can be READ only by its owner and by
--     people who share an ACTIVE trip with the owner. No anonymous access of any kind. Photos are shown through short-lived signed URLs.
--   * profiles.avatar_path must be empty or point into the owner's own folder with the exact expected shape, so nobody can point their
--     profile at someone else's file.
--   * list_trip_member_avatars(): the avatar paths of the people on a trip, for active members of that trip only (profile rows are private).
-- Nothing here stores image bytes in a table, and no secret key is involved.
-- STATUS: written and tested locally; NOT applied to the live project until approved.

do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Supabase Storage is not available in this database; apply this migration to the Supabase project.';
  end if;
end $$;

-- A pre-existing, unrelated PERMISSIVE policy on storage.objects could silently grant access to this bucket (permissive policies are OR-ed).
-- Refuse to continue if one exists that is not restricted to some OTHER bucket. A normal Supabase project has none; if this stops you, review
-- the named policy in the dashboard (Storage > Policies) and restrict or remove it deliberately, then re-run.
do $$
declare
  v_names text;
begin
  select string_agg(p.policyname, ', ') into v_names
    from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'PERMISSIVE'
     and p.policyname not like 'avatars\_%'
     and ((coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) !~ 'bucket_id'
          or (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~ 'avatars');
  if v_names is not null then
    raise exception 'Another Storage policy could grant access to the avatars bucket: %. Review it before applying this migration.', v_names;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. The bucket (private, one allowed type, small)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 524288, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 524288, allowed_mime_types = array['image/jpeg'];

-- ---------------------------------------------------------------------------
-- 2. Who shares an active trip with whom (internal helper)
-- ---------------------------------------------------------------------------
create or replace function public.shares_active_trip_with(p_other_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.trip_members me
      join public.trip_members other on other.trip_id = me.trip_id
     where me.user_id = (select auth.uid()) and me.status = 'active'
       and other.user_id = p_other_user and other.status = 'active'
  );
$$;

revoke all on function public.shares_active_trip_with(uuid) from public, anon;
grant execute on function public.shares_active_trip_with(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Storage policies on the bucket "avatars"
-- ---------------------------------------------------------------------------
drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists avatars_select_own_or_shared_trip on storage.objects;
create policy avatars_select_own_or_shared_trip on storage.objects
  for select to authenticated
  using (
    bucket_id = 'avatars'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or ((storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          and public.shares_active_trip_with(((storage.foldername(name))[1])::uuid))
    )
  );

-- ---------------------------------------------------------------------------
-- 4. profiles.avatar_path: empty, or exactly "<own id>/<uuid>.jpg"
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_avatar_path_own_folder;
alter table public.profiles
  add constraint profiles_avatar_path_own_folder
  check (avatar_path is null or avatar_path ~ ('^' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'));

-- ---------------------------------------------------------------------------
-- 5. list_trip_member_avatars(): who on this trip has a photo (active members only may ask; former members' photos are not listed)
-- ---------------------------------------------------------------------------
create or replace function public.list_trip_member_avatars(p_trip_id uuid)
returns table (member_id uuid, avatar_path text)
language plpgsql
stable
security definer
set search_path = ''
as $$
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
    select m.id, p.avatar_path
      from public.trip_members m
      join public.profiles p on p.id = m.user_id
     where m.trip_id = p_trip_id and m.status = 'active' and m.user_id is not null and p.avatar_path is not null;
end;
$$;

revoke all on function public.list_trip_member_avatars(uuid) from public, anon;
grant execute on function public.list_trip_member_avatars(uuid) to authenticated;
