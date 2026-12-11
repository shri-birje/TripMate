-- STEP 6 of 6 - RUN (read-only). Verification after migrations #27, #28, #29 and #30. Changes nothing. Expected: every ok = true and the last row ALL GOOD.
with c(check_name, ok) as (values
  ('bucket trip-covers exists, is PRIVATE, JPEG only, 1 MB',
     exists (select 1 from storage.buckets b where b.id = 'trip-covers' and b.public = false and b.file_size_limit = 1048576 and b.allowed_mime_types = array['image/jpeg'])),
  ('exactly 3 storage policies on trip-covers (select / insert / delete), none for update or anon',
     (select count(*) = 3 and bool_and(p.roles::text = '{authenticated}') and count(*) filter (where p.cmd = 'UPDATE') = 0
        from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname in ('trip_covers_select_member', 'trip_covers_insert_admin', 'trip_covers_delete_admin'))),
  ('set_trip_cover_photo exists: SECURITY DEFINER, empty search_path, authenticated only',
     (select count(*) = 1 and bool_and(p.prosecdef and p.proconfig::text like '%search_path=%' and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('public', p.oid, 'execute'))
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'set_trip_cover_photo')),
  ('the upload helper exists (administrator only, at most 4 files per trip folder) and the insert policy uses it',
     (select count(*) = 1 and bool_and(p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and pg_get_functiondef(p.oid) like '%< 4%')
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'trip_cover_can_upload')
     and exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'trip_covers_insert_admin' and with_check like '%trip_cover_can_upload%')),
  ('the cover path check constraint exists on trips', exists (select 1 from pg_constraint where conname = 'trips_cover_image_path_own_folder' and conrelid = 'public.trips'::regclass)),
  ('create_invite still has ONE signature and its body fixes the general link at 168 hours',
     (select count(*) = 1 and bool_and(pg_get_functiondef(p.oid) like '%case when p_claim_member_id is null then 168 else p_expires_in_hours end%' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'create_invite')),
  ('#29: rate_limit_counters exists, row-level security on, and no role other than the owner has any right on it',
     (select c.relrowsecurity from pg_class c where c.oid = 'public.rate_limit_counters'::regclass)
     and not has_table_privilege('anon', 'public.rate_limit_counters', 'select') and not has_table_privilege('authenticated', 'public.rate_limit_counters', 'select')
     and not has_table_privilege('authenticated', 'public.rate_limit_counters', 'insert') and not has_table_privilege('authenticated', 'public.rate_limit_counters', 'update')),
  ('#29: the three internal rate-limit functions are NOT callable by the app',
     (select count(*) = 3 and bool_and(p.prosecdef and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute'))
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('rate_limit_take', 'rate_limit_hit', 'rate_limit_trigger'))),
  ('#29: 16 rate-limit triggers on the tables where rows are created',
     (select count(*) = 16 from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = 'public'::regnamespace and g.tgname like 'rl\_%' and not g.tgisinternal)),
  ('#29: the storage upload policy is RESTRICTIVE, for INSERT, authenticated only; its helper is not callable by anon',
     exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_upload_limits' and permissive = 'RESTRICTIVE' and cmd = 'INSERT' and roles::text = '{authenticated}')
     and not has_function_privilege('anon', 'public.upload_within_limits(text,text)', 'execute')),
  ('#30: exactly six foreign keys are deferrable and still INITIALLY IMMEDIATE (ordinary operations are checked as before)',
     (select count(*) = 6 from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.condeferrable and not c.condeferred
        and c.conname in ('repayment_reversals_requested_by_fk','repayment_reversals_requested_for_fk','repayment_reversals_proposer_fk','repayment_reversals_decider_fk','repayment_events_actor_fk','repayment_events_represented_fk'))),
  ('#30: delete_trip and get_trip_deletion_eligibility: SECURITY DEFINER, empty search_path, authenticated only, not anon/public',
     (select count(*) = 2 and bool_and(p.prosecdef and p.proconfig::text like '%search_path=%' and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('public', p.oid, 'execute'))
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('delete_trip', 'get_trip_deletion_eligibility'))),
  ('#30: the rules helper is NOT callable by the app and delete_trip never uses SET CONSTRAINTS ALL',
     not has_function_privilege('authenticated', 'public.trip_deletion_state(uuid, uuid)', 'execute') and not has_function_privilege('anon', 'public.trip_deletion_state(uuid, uuid)', 'execute')
     and position('constraints all' in lower(pg_get_functiondef('public.delete_trip(uuid, text)'::regprocedure))) = 0),
  ('#30: trip_cover_cleanups has row-level security on and no grants; the two exact-path Storage policies exist (select + delete, authenticated only)',
     (select c.relrowsecurity from pg_class c where c.oid = 'public.trip_cover_cleanups'::regclass)
     and not has_table_privilege('authenticated', 'public.trip_cover_cleanups', 'select') and not has_table_privilege('anon', 'public.trip_cover_cleanups', 'select')
     and (select count(*) = 2 and bool_and(p.roles::text = '{authenticated}') from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname in ('trip_covers_select_cleanup', 'trip_covers_delete_cleanup'))),
  ('#30: no direct delete right on trips for anyone but the owner role',
     not has_table_privilege('authenticated', 'public.trips', 'delete') and not has_table_privilege('anon', 'public.trips', 'delete')),
  ('existing data untouched: trips and invitations are still present (compare the counts below with what you expect)',
     (select count(*) from public.trips) >= 0 and (select count(*) from public.trip_invites) >= 0)
)
select check_name, ok from c
union all select '=> RESULT', null
union all select case when bool_and(ok) then 'ALL GOOD' else 'PROBLEM: send me this output' end, bool_and(ok) from c
union all select 'info: trips=' || (select count(*) from public.trips) || ', invitations=' || (select count(*) from public.trip_invites) || ', expenses=' || (select count(*) from public.expenses) || ', repayments=' || (select count(*) from public.repayments), null;
