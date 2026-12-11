-- STEP 1 of 6 - RUN (read-only). Preflight for migrations #27, #28, #29 and #30. Changes nothing. Expected: every ok = true and the last row READY.
with c(check_name, ok) as (values
  ('#1-#26 present: get_trip_plan_summary, trips, trip_invites', to_regprocedure('public.get_trip_plan_summary(uuid, date)') is not null and to_regclass('public.trips') is not null and to_regclass('public.trip_invites') is not null),
  ('Supabase Storage is available', to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null),
  ('create_invite(uuid, uuid, integer) exists (will be replaced by the 7-day version)', to_regprocedure('public.create_invite(uuid, uuid, integer)') is not null),
  ('#27 NOT applied yet: no set_trip_cover_photo', to_regprocedure('public.set_trip_cover_photo(uuid, text)') is null),
  ('#27 NOT applied yet: no trip-covers bucket', not exists (select 1 from storage.buckets where id = 'trip-covers')),
  ('#28 NOT applied yet: create_invite does not already fix the general link at 7 days', to_regprocedure('public.create_invite(uuid, uuid, integer)') is not null and position('ALWAYS valid for 7 days' in pg_get_functiondef('public.create_invite(uuid, uuid, integer)'::regprocedure)) = 0),
  ('#29 NOT applied yet: no rate_limit_counters table and no storage_upload_limits policy', to_regclass('public.rate_limit_counters') is null and not exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'storage_upload_limits')),
  ('#30 NOT applied yet: no delete_trip function and no trip_cover_cleanups table', to_regprocedure('public.delete_trip(uuid, text)') is null and to_regclass('public.trip_cover_cleanups') is null),
  ('the six repayment-history foreign keys #30 will relax exist and are still immediate and not deferrable', (select count(*) = 6 and bool_and(not c.condeferrable) from pg_constraint c where c.conname in ('repayment_reversals_requested_by_fk','repayment_reversals_requested_for_fk','repayment_reversals_proposer_fk','repayment_reversals_decider_fk','repayment_events_actor_fk','repayment_events_represented_fk') and c.contype = 'f')),
  ('no trip yet has the new internal helper names (trip_deletion_state, list_my_cover_cleanups)', to_regprocedure('public.trip_deletion_state(uuid, uuid)') is null and to_regprocedure('public.list_my_cover_cleanups()') is null),
  ('no trip has a cover_image_path yet (the column was never used)', not exists (select 1 from public.trips where cover_image_path is not null))
)
select check_name, ok from c
union all select '=> RESULT', null
union all select case when bool_and(ok) then 'READY: safe to continue with step 2 (migration #27)' else 'NOT READY: do not run it; send me this output' end, bool_and(ok) from c;
