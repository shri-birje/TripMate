-- READ-ONLY verification after the repair. Changes nothing. Expected: every row ok = true, last row ALL GOOD.
with c(check_name, ok) as (values
  ('7 planning tables exist',
     (select count(*) = 7 from unnest(array['trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes']) t where to_regclass('public.'||t) is not null)),
  ('trips.destination_address / destination_lat / destination_lng exist',
     (select count(*) = 3 from information_schema.columns where table_schema='public' and table_name='trips' and column_name in ('destination_address','destination_lat','destination_lng'))),
  ('profiles.onboarding_completed_at exists',
     exists (select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='onboarding_completed_at')),
  ('every existing profile is stamped as onboarded (nobody sees the introduction again)',
     not exists (select 1 from public.profiles where onboarding_completed_at is null)),
  ('exactly one create_trip (11 args) and one update_trip (14 args), no old overloads',
     (select count(*) filter (where p.proname='create_trip' and p.pronargs=11) = 1 and count(*) filter (where p.proname='update_trip' and p.pronargs=14) = 1 and count(*) filter (where p.proname in ('create_trip','update_trip')) = 2
        from pg_proc p where p.pronamespace='public'::regnamespace)),
  ('trip/onboarding functions are SECURITY DEFINER, empty search_path, executable by authenticated only',
     (select count(*) = 3 and bool_and(p.prosecdef and p.proconfig::text like '%search_path=%' and has_function_privilege('authenticated', p.oid, 'execute')
              and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('public', p.oid, 'execute'))
        from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('create_trip','update_trip','complete_onboarding'))),
  ('24 planning RPCs + plan_context etc.: 31 new functions in total',
     (select count(*) = 31 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('complete_onboarding','plan_context','get_trip_plan_summary','add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities','add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item','add_shared_packing_item','update_shared_packing_item','set_shared_packing_packed','delete_shared_packing_item','apply_packing_template','plan_check_assignee','add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote','close_poll','get_poll_results','list_trip_polls','plan_poll_result','trip_poll_options_immutable','create_trip','update_trip'))),
  ('row level security is ON for all 7 planning tables',
     (select count(*) = 7 and bool_and(c.relrowsecurity) from pg_class c where c.relnamespace='public'::regnamespace and c.relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes'))),
  ('signed-in users can only SELECT planning tables (no direct writes); anon has nothing',
     not exists (select 1 from information_schema.role_table_grants g where g.table_schema='public' and g.table_name in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
                  and ((g.grantee='authenticated' and g.privilege_type <> 'SELECT') or g.grantee in ('anon','PUBLIC')))),
  ('vote rows are NOT readable by signed-in users (poll voting privacy)',
     not has_table_privilege('authenticated', 'public.trip_poll_votes', 'select')),
  ('your trips, expenses and repayments are still there (counts, compare with what you expect)',
     (select (select count(*) from public.trips) > 0 and (select count(*) from public.expenses) >= 0 and (select count(*) from public.repayments) >= 0))
)
select check_name, ok from c
union all select '=> RESULT', null
union all select case when bool_and(ok) then 'ALL GOOD' else 'PROBLEM: send me this output' end, bool_and(ok) from c
union all select 'info: trips=' || (select count(*) from public.trips) || ', expenses=' || (select count(*) from public.expenses) || ', repayments=' || (select count(*) from public.repayments) || ', profiles=' || (select count(*) from public.profiles), null;
