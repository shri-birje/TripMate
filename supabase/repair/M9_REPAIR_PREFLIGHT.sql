-- READ-ONLY preflight for the M9 repair. Changes nothing. Expected: every row has ok = true, and the last row says READY.
with c(check_name, ok) as (values
  ('financial tables present (trips, trip_members, profiles, expenses, expense_payers, expense_splits, repayments, categories)',
     (select count(*) = 8 from unnest(array['trips','trip_members','profiles','expenses','expense_payers','expense_splits','repayments','categories']) t where to_regclass('public.'||t) is not null)),
  ('#19 present: trips.cover_key and trip_cover_catalogue',
     exists (select 1 from information_schema.columns where table_schema='public' and table_name='trips' and column_name='cover_key') and to_regclass('public.trip_cover_catalogue') is not null),
  ('trip_role_of(uuid, uuid) present (needed by update_trip)', to_regprocedure('public.trip_role_of(uuid, uuid)') is not null),
  ('the 7 planning tables are ABSENT',
     (select count(*) = 0 from unnest(array['trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes']) t where to_regclass('public.'||t) is not null)),
  ('trips.destination_* and profiles.onboarding_completed_at are ABSENT',
     not exists (select 1 from information_schema.columns where table_schema='public' and ((table_name='trips' and column_name like 'destination\_%' escape '\' and column_name not in ('destination')) or (table_name='profiles' and column_name='onboarding_completed_at')))),
  ('NO create_trip / update_trip / complete_onboarding / plan_* / packing / task / poll / activity functions exist',
     not exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('create_trip','update_trip','complete_onboarding','plan_context','get_trip_plan_summary','add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities','add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item','add_shared_packing_item','update_shared_packing_item','set_shared_packing_packed','delete_shared_packing_item','apply_packing_template','plan_check_assignee','add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote','close_poll','get_poll_results','list_trip_polls','plan_poll_result','trip_poll_options_immutable')))
)
select check_name, ok from c
union all select '=> RESULT', null
union all select case when bool_and(ok) then 'READY: safe to run the repair' else 'NOT READY: do not run the repair; send me this output' end, bool_and(ok) from c;
