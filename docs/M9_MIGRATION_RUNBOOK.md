# M9 migration runbook: applying the seven planning migrations

Status: **NOT APPLIED anywhere. Rollout route: the Supabase SQL editor only.** Do not use `supabase db push`, `supabase migration repair` or `supabase db reset` for this rollout (migrations #1 to #19 were applied by hand and the project has no reliable migration-history table, so nothing below depends on one: every check reads the real schema and function signatures). Nothing here has been run against a live project. Every SQL block in sections 1, 3 and 4 was executed against the
local PGlite test database (see section 6). This project is forward-only: the undo SQL in section 2 exists for use **only before any user has
created planning data**, and only on a project that has none (check with query V10 first).

## 0. The seven migrations (apply in exactly this order, one at a time)

| # | File | Adds |
|---|---|---|
| 20 | `20261209100000_trip_destination_place.sql` | 3 columns on `trips` (+4 checks); replaces `create_trip` and `update_trip` (new signatures) |
| 21 | `20261210100000_onboarding_state.sql` | `profiles.onboarding_completed_at` (backfilled), `complete_onboarding()` |
| 22 | `20261210200000_plan_itinerary.sql` | helper `plan_context`; table `trip_activities`; 5 itinerary functions |
| 23 | `20261210210000_plan_packing.sql` | helper `plan_check_assignee`; tables `personal_packing_items`, `shared_packing_items`; 9 functions |
| 24 | `20261210220000_plan_tasks.sql` | table `trip_tasks`; 4 functions (needs `plan_check_assignee` from 23) |
| 25 | `20261210230000_plan_polls.sql` | tables `trip_polls`, `trip_poll_options`, `trip_poll_votes`; trigger function; helper `plan_poll_result`; 5 functions |
| 26 | `20261210235000_plan_summary.sql` | `get_trip_plan_summary` (needs `trip_poll_votes` from 25) |

(The numbers follow file order; the file headers, `docs/M9_PLANNING.md` and the ADR use the same numbers.)

None of the files contains `begin`/`commit`, and none is re-runnable: they use plain `create table`, `create function`, `alter table add column`
and (#20) plain `drop function`. Running one twice fails on the first statement. So **always wrap each file in a transaction** so that a failure
leaves nothing behind.

## 1. Applying (Supabase SQL editor only)

**Rules for the whole rollout**
* Use the SQL editor, one file at a time, each file inside its own `begin; ... commit;`. Nothing else.
* **Do not** run `supabase db push`, `supabase migration repair` or `supabase db reset`. Do not insert into, repair or "tidy" `supabase_migrations.schema_migrations`; this project's history table was absent while #1 to #19 were applied by hand, so it is not evidence of anything and is not used here.
* **Nothing in this runbook runs by itself.** The undo SQL in section 2 is never executed automatically and is not part of the rollout. Use it only deliberately, by hand, after reading it.
* On any error: stop. Do not edit the file and do not run the next one. Copy the exact error text.

### Step A. Pre-flight: prove the real schema is what #1 to #19 left (read-only)
Run each query in the SQL editor. These read the catalog; they change nothing.

**A1. Everything from #1 to #19 is present** (21 tables, 24 key functions, 2 columns, the `avatars` bucket). Expect **0 rows**; any row is a missing object, so stop.
```sql
with expected(kind, name) as (values
  ('table','categories'), ('table','expense_payers'), ('table','expense_revisions'), ('table','expense_splits'),
  ('table','expenses'), ('table','legal_acceptances'), ('table','legal_config'), ('table','legal_documents'),
  ('table','profiles'), ('table','repayment_events'), ('table','repayment_reversals'), ('table','repayments'),
  ('table','trip_category_budgets'), ('table','trip_collaboration'), ('table','trip_cover_catalogue'), ('table','trip_invites'),
  ('table','trip_join_requests'), ('table','trip_member_budgets'), ('table','trip_member_events'), ('table','trip_members'),
  ('table','trips'), ('function','is_trip_member'), ('function','create_trip'), ('function','update_trip'),
  ('function','set_trip_archived'), ('function','list_trip_members'), ('function','set_member_role'), ('function','remove_member'),
  ('function','leave_trip'), ('function','create_invite'), ('function','request_to_join'), ('function','create_expense'),
  ('function','update_expense'), ('function','delete_expense'), ('function','restore_expense'), ('function','create_repayment'),
  ('function','confirm_repayment'), ('function','create_attested_repayment'), ('function','set_my_budget'), ('function','set_category_budget'),
  ('function','legal_status'), ('function','accept_legal'), ('function','list_trip_member_avatars'), ('function','handle_new_user'),
  ('function','set_updated_at'), ('column','trips.cover_key'), ('column','profiles.avatar_path'), ('bucket','avatars')
)
select e.kind, e.name as missing
  from expected e
 where not case e.kind
         when 'table'    then exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname = e.name)
         when 'function' then exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = e.name)
         when 'column'   then exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name = split_part(e.name, '.', 1) and k.column_name = split_part(e.name, '.', 2))
         else                 exists (select 1 from storage.buckets bk where bk.id = e.name)
       end;
```

**A2. The trip functions still have the #19 signatures.** Expect **exactly these 2 rows** (if `create_trip` or `update_trip` already shows more parameters, #20 was partly applied: stop).

| proname | arguments |
|---|---|
| create_trip | p_name text, p_destination text, p_start_date date, p_end_date date, p_description text, p_budget_minor bigint, p_currency text, p_cover_key text |
| update_trip | p_trip_id uuid, p_expected_version integer, p_name text, p_destination text, p_start_date date, p_end_date date, p_description text, p_budget_minor bigint, p_cover_key text, p_cover_set boolean |

```sql
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname in ('create_trip', 'update_trip')
 order by 1;
```

**A3. None of the new objects exist yet** (7 tables, 29 functions, 4 columns). Expect **0 rows**. Any row means an earlier attempt left something behind: stop and report it.
```sql
select 'table' as kind, c.relname as name
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
   and c.relname in ('trip_activities', 'personal_packing_items', 'shared_packing_items', 'trip_tasks', 'trip_polls', 'trip_poll_options', 'trip_poll_votes')
union all
select 'function', p.proname
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in (
     'add_activity', 'add_personal_packing_item', 'add_shared_packing_item', 'add_task', 'apply_packing_template',
     'cast_vote', 'close_poll', 'complete_onboarding', 'create_poll', 'delete_activity',
     'delete_personal_packing_item', 'delete_shared_packing_item', 'delete_task', 'get_poll_results', 'get_trip_plan_summary',
     'list_trip_polls', 'plan_check_assignee', 'plan_context', 'plan_poll_result', 'reorder_activities',
     'set_activity_completed', 'set_personal_packing_packed', 'set_shared_packing_packed', 'set_task_completed', 'trip_poll_options_immutable',
     'update_activity', 'update_personal_packing_item', 'update_shared_packing_item', 'update_task')
union all
select 'column', k.table_name || '.' || k.column_name
  from information_schema.columns k
 where k.table_schema = 'public'
   and ((k.table_name = 'trips' and k.column_name in ('destination_address', 'destination_lat', 'destination_lng'))
     or (k.table_name = 'profiles' and k.column_name = 'onboarding_completed_at'));
```

Also confirm (Dashboard > Database > Backups, or `supabase db dump` run read-only on your machine) that you have a recent backup, and apply during a quiet moment. #20 drops and recreates `create_trip`/`update_trip` inside its transaction; a caller in that instant waits for the transaction, it does not see a missing function. After #20 **an old app build still works** (every new parameter has a default); the new build needs #20 to save a destination place.

### Step B. Apply the seven files, one at a time
For each file in section 0, in order:
1. Open the file in VS Code, select all, copy.
2. New SQL editor tab: type `begin;`, paste, type `commit;` after it, Run. Expect **"Success. No rows returned"**.
3. If the editor reports an error, the transaction is aborted and nothing from that file persists. If it still shows an open transaction run `rollback;`. Stop (see "What a failure leaves behind").
4. Run the **progress query** below and compare with the table. All four numbers must match exactly before you run the next file.

**Progress query** (read-only; the numbers are cumulative):
```sql
select
  (select count(*) from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and c.relname in ('trip_activities', 'personal_packing_items', 'shared_packing_items', 'trip_tasks', 'trip_polls', 'trip_poll_options', 'trip_poll_votes')) as planning_tables,
  (select count(distinct p.proname) from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in (
        'add_activity', 'add_personal_packing_item', 'add_shared_packing_item', 'add_task', 'apply_packing_template',
        'cast_vote', 'close_poll', 'complete_onboarding', 'create_poll', 'delete_activity',
        'delete_personal_packing_item', 'delete_shared_packing_item', 'delete_task', 'get_poll_results', 'get_trip_plan_summary',
        'list_trip_polls', 'plan_check_assignee', 'plan_context', 'plan_poll_result', 'reorder_activities',
        'set_activity_completed', 'set_personal_packing_packed', 'set_shared_packing_packed', 'set_task_completed', 'trip_poll_options_immutable',
        'update_activity', 'update_personal_packing_item', 'update_shared_packing_item', 'update_task')) as new_functions,
  (select count(*) from information_schema.columns k
    where k.table_schema = 'public' and k.table_name = 'trips'
      and k.column_name in ('destination_address', 'destination_lat', 'destination_lng')) as trips_place_columns,
  (select count(*) from information_schema.columns k
    where k.table_schema = 'public' and k.table_name = 'profiles'
      and k.column_name = 'onboarding_completed_at') as onboarding_column;
```

| After applying | planning_tables | new_functions | trips_place_columns | onboarding_column | Also check |
|---|---|---|---|---|---|
| (before, from Step A) | 0 | 0 | 0 | 0 | A3 returns 0 rows |
| #20 trip_destination_place | 0 | 0 | 3 | 0 | V7 (2 rows with the new signatures), V8 |
| #21 onboarding_state | 0 | 1 | 3 | 1 | V9 (0 existing profiles without a stamp) |
| #22 plan_itinerary | 1 | 7 | 3 | 1 | |
| #23 plan_packing | 3 | 17 | 3 | 1 | |
| #24 plan_tasks | 4 | 21 | 3 | 1 | |
| #25 plan_polls | 7 | 28 | 3 | 1 | |
| #26 plan_summary | 7 | 29 | 3 | 1 | |

### Step C. After #26: full verification and the smoke test
Run section 3 (V2 to V13) and section 4. Every query states its expected result. The rollout is complete only when all of them match. V1 is not used.

### What a failure leaves behind
* Wrapped in `begin; ... commit;` (the only supported way): nothing from the failing file. The progress query must still show the previous row of the table above.
* Unwrapped (someone pasted without `begin;`): statements before the error are committed one by one. Typical partial states: #22 has the table but not the functions; #25 has tables but not the policies. Do **not** re-run the file. Tell me the progress-query numbers and the error; the undo SQL for that file (section 2; every statement uses `if exists`) is there for you to read and run **by hand only if you decide to**. Then run the file again, wrapped.
* #20 and #21 are the only files touching existing objects (`trips`, `profiles`, `create_trip`, `update_trip`). A partial #20 can leave the three columns without the new functions, or the old functions dropped.

## 2. Manual undo (reference only; NEVER executed automatically; ONLY before any user data exists; forward-only project)

**WARNING: running only step 1 leaves the project WITHOUT `create_trip`/`update_trip` (this happened). Step 2 is mandatory in the same transaction. If it already happened, see `docs/M9_REPAIR_RUNBOOK.md`.**

**This section is not part of the rollout.** No step above runs it, and nothing here should be pasted unless you have decided, after reading it, to undo a specific file by hand.

**Danger: each of these destroys data in the objects it drops.** Run only on a project where V10 (section 3) shows every planning table empty
(and for #20/#21 where you accept losing destination places / onboarding stamps). Undo in **reverse order** (26 first). Wrap each in `begin; ... commit;`.

```sql
-- UNDO #26 plan_summary
drop function if exists public.get_trip_plan_summary(uuid, date);

-- UNDO #25 plan_polls
drop function if exists public.list_trip_polls(uuid);
drop function if exists public.get_poll_results(uuid, uuid);
drop function if exists public.close_poll(uuid, uuid);
drop function if exists public.cast_vote(uuid, uuid, uuid);
drop function if exists public.create_poll(uuid, text, text[]);
drop function if exists public.plan_poll_result(uuid, uuid);
drop table if exists public.trip_poll_votes;
drop table if exists public.trip_poll_options;   -- the immutability triggers go with the table
drop table if exists public.trip_polls;
drop function if exists public.trip_poll_options_immutable();

-- UNDO #24 plan_tasks
drop function if exists public.add_task(uuid, text, text, uuid, date);
drop function if exists public.update_task(uuid, uuid, int, text, text, uuid, date);
drop function if exists public.set_task_completed(uuid, uuid, boolean);
drop function if exists public.delete_task(uuid, uuid);
drop table if exists public.trip_tasks;

-- UNDO #23 plan_packing
drop function if exists public.apply_packing_template(uuid, text, text, jsonb);
drop function if exists public.add_personal_packing_item(uuid, text, int, text);
drop function if exists public.update_personal_packing_item(uuid, uuid, text, int, text);
drop function if exists public.set_personal_packing_packed(uuid, uuid, boolean);
drop function if exists public.delete_personal_packing_item(uuid, uuid);
drop function if exists public.add_shared_packing_item(uuid, text, int, text, uuid);
drop function if exists public.update_shared_packing_item(uuid, uuid, int, text, int, text, uuid);
drop function if exists public.set_shared_packing_packed(uuid, uuid, boolean);
drop function if exists public.delete_shared_packing_item(uuid, uuid);
drop function if exists public.plan_check_assignee(uuid, uuid);
drop table if exists public.personal_packing_items;
drop table if exists public.shared_packing_items;

-- UNDO #22 plan_itinerary
drop function if exists public.add_activity(uuid, text, date, time, time, text, text, double precision, double precision, text, bigint);
drop function if exists public.update_activity(uuid, uuid, int, text, date, time, time, text, text, double precision, double precision, text, bigint);
drop function if exists public.delete_activity(uuid, uuid);
drop function if exists public.set_activity_completed(uuid, uuid, boolean);
drop function if exists public.reorder_activities(uuid, date, uuid[]);
drop table if exists public.trip_activities;
drop function if exists public.plan_context(uuid, boolean);

-- UNDO #21 onboarding_state
drop function if exists public.complete_onboarding();
alter table public.profiles drop column if exists onboarding_completed_at;

-- UNDO #20 trip_destination_place (step 1: remove the new functions and columns)
drop function if exists public.create_trip(text, text, date, date, text, bigint, text, text, text, double precision, double precision);
drop function if exists public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean, text, double precision, double precision, boolean);
alter table public.trips
  drop constraint if exists trips_destination_address_length, drop constraint if exists trips_destination_lat_range,
  drop constraint if exists trips_destination_lng_range, drop constraint if exists trips_destination_coords_pair;
alter table public.trips drop column if exists destination_address, drop column if exists destination_lat, drop column if exists destination_lng;
-- UNDO #20 step 2: restore migration #19's versions. In 20261203100000_trip_cover.sql copy from the line
-- "create function public.create_trip(" (line 71) down to and including
-- "grant execute on function public.update_trip(uuid, int, text, text, date, date, text, bigint, text, boolean) to authenticated;" (line 217)
-- and run it in the same transaction. Verify with V6 (old signatures present, new ones gone).
```

After an undo run `notify pgrst, 'reload schema';` and then the progress query (section 1, Step B) to confirm the objects are gone. Do not touch `supabase_migrations.schema_migrations`.

## 3. Post-migration verification (read-only; run in the SQL editor as the project owner)

Every query is a single `select`. The expected result is written under it. Run all after #26 (V7 to V9 may also be run after #20 and #21).

**V1 (not used.)** The migration-history table is not relied on for this rollout; Step A and the progress query read the real schema instead.

**V2 the seven tables exist and row level security is on**
```sql
select c.relname, c.relrowsecurity as rls_on, c.relforcerowsecurity as rls_forced
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
   and c.relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
 order by 1;
```
Expect 7 rows, `rls_on = true` on all, `rls_forced = false` on all (the owner-run definer functions rely on bypassing).

**V3 policies: select only; none on the votes table**
```sql
select tablename, policyname, cmd, roles::text as roles
  from pg_policies
 where schemaname = 'public'
   and tablename in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
 order by 1, 2;
```
Expect exactly 6 rows, all `cmd = SELECT`, roles `{authenticated}`:
`personal_packing_items / personal_packing_select_owner`, `shared_packing_items / shared_packing_select_members`, `trip_activities / trip_activities_select_members`,
`trip_poll_options / trip_poll_options_select_members`, `trip_polls / trip_polls_select_members`, `trip_tasks / trip_tasks_select_members`.
No row for `trip_poll_votes`.

**V4 table privileges: authenticated has SELECT only (none on votes); anon has nothing**
```sql
select t.relname,
       has_table_privilege('anon', t.oid, 'SELECT')          as anon_select,
       has_table_privilege('anon', t.oid, 'INSERT')          as anon_insert,
       has_table_privilege('anon', t.oid, 'UPDATE')          as anon_update,
       has_table_privilege('anon', t.oid, 'DELETE')          as anon_delete,
       has_table_privilege('authenticated', t.oid, 'SELECT') as auth_select,
       has_table_privilege('authenticated', t.oid, 'INSERT') as auth_insert,
       has_table_privilege('authenticated', t.oid, 'UPDATE') as auth_update,
       has_table_privilege('authenticated', t.oid, 'DELETE') as auth_delete,
       has_table_privilege('authenticated', t.oid, 'TRUNCATE') as auth_truncate,
       has_table_privilege('authenticated', t.oid, 'REFERENCES') as auth_references,
       has_table_privilege('authenticated', t.oid, 'TRIGGER') as auth_trigger
  from pg_class t
 where t.relnamespace = 'public'::regnamespace and t.relkind = 'r'
   and t.relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
 order by 1;
```
Expect 7 rows. Every column `false` except `auth_select`, which is `true` for all rows **except `trip_poll_votes` (false)**.
Column-level privileges (an extra grant can hide there): this must return 0 rows:
```sql
select table_name, column_name, grantee, privilege_type from information_schema.column_privileges
 where table_schema = 'public' and grantee in ('anon','authenticated','PUBLIC')
   and table_name in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
   and privilege_type <> 'SELECT';
```

**V5 functions: SECURITY DEFINER with an empty search_path**
```sql
select p.oid::regprocedure::text as signature, p.prosecdef as security_definer, p.proconfig as config
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and (p.proname like 'plan\_%' or p.proname = 'complete_onboarding' or p.proname = 'trip_poll_options_immutable'
        or p.proname in ('add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities',
          'add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item',
          'add_shared_packing_item','update_shared_packing_item','set_shared_packing_packed','delete_shared_packing_item','apply_packing_template',
          'add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote','close_poll','get_poll_results','list_trip_polls','get_trip_plan_summary'))
 order by 1;
```
Expect 29 rows. `config = {search_path=""}` on all 29. `security_definer = true` on 28; `false` only for `trip_poll_options_immutable()` (a trigger function).
The 29: 24 planning RPCs, `complete_onboarding`, helpers `plan_context`, `plan_check_assignee`, `plan_poll_result`, and `trip_poll_options_immutable`.

**V6 EXECUTE grants: nobody anonymous; signed-in users only on the RPCs, not on the helpers**
```sql
select p.oid::regprocedure::text as signature,
       has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_can,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can,
       exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_can
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and (p.proname like 'plan\_%' or p.proname = 'complete_onboarding' or p.proname = 'trip_poll_options_immutable'
        or p.proname in ('add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities',
          'add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item',
          'add_shared_packing_item','update_shared_packing_item','set_shared_packing_packed','delete_shared_packing_item','apply_packing_template',
          'add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote','close_poll','get_poll_results','list_trip_polls','get_trip_plan_summary'))
 order by 1;
```
Expect 29 rows. `anon_can = false` and `public_can = false` on **all**. `authenticated_can = true` on the 25 RPCs (24 planning + `complete_onboarding`) and `false` on exactly 4:
`plan_context`, `plan_check_assignee`, `plan_poll_result`, `trip_poll_options_immutable`.

**V7 create_trip / update_trip: new signatures present, old ones gone, properties preserved**
```sql
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as security_definer, p.proconfig as config,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can, has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname in ('create_trip', 'update_trip')
 order by 1;
```
Expect **exactly 2 rows** (one overload each; a third row means an old signature survived):
`create_trip` arguments end `..., p_cover_key text, p_destination_address text, p_destination_lat double precision, p_destination_lng double precision` (11 arguments);
`update_trip` arguments end `..., p_cover_set boolean, p_destination_address text, p_destination_lat double precision, p_destination_lng double precision, p_destination_place_set boolean` (14 arguments).
Both: `security_definer = true`, `config = {search_path=""}`, `anon_can = false`, `authenticated_can = true`.

**V8 trips place columns and profile onboarding column**
```sql
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'trips' and column_name in ('destination_address','destination_lat','destination_lng'))
     or (table_name = 'profiles' and column_name = 'onboarding_completed_at'))
 order by 1, 2;
```
Expect 4 rows: trips `destination_address` text YES, `destination_lat` double precision YES, `destination_lng` double precision YES; profiles `onboarding_completed_at` timestamp with time zone YES.

**V9 onboarding backfill and who may write the column**
```sql
select count(*)                                                        as profiles_total,
       count(*) filter (where onboarding_completed_at is null)         as still_null,
       count(*) filter (where deleted_at is not null)                  as soft_deleted,
       count(*) filter (where deleted_at is not null and onboarding_completed_at is null) as soft_deleted_null,
       has_column_privilege('authenticated', 'public.profiles', 'onboarding_completed_at', 'UPDATE') as client_can_write,
       has_column_privilege('authenticated', 'public.profiles', 'onboarding_completed_at', 'SELECT') as client_can_read,
       has_column_privilege('anon', 'public.profiles', 'onboarding_completed_at', 'SELECT')          as anon_can_read
  from public.profiles;
```
Run **right after #21 and before anyone signs up**: `still_null = 0` and `soft_deleted_null = 0` (soft-deleted profiles are stamped too);
`client_can_write = false`, `client_can_read = true`, `anon_can_read = false`. Later, `still_null` legitimately counts people who signed up after the migration
and have not finished the introduction. (The query needs the project owner; the table is row-secured for signed-in users.)

**V10 planning tables are empty right after migration**
```sql
select (select count(*) from public.trip_activities)         as trip_activities,
       (select count(*) from public.personal_packing_items)  as personal_packing_items,
       (select count(*) from public.shared_packing_items)    as shared_packing_items,
       (select count(*) from public.trip_tasks)              as trip_tasks,
       (select count(*) from public.trip_polls)              as trip_polls,
       (select count(*) from public.trip_poll_options)       as trip_poll_options,
       (select count(*) from public.trip_poll_votes)         as trip_poll_votes;
```
Expect all seven `0` immediately after migration (run as the owner, which bypasses row security so the counts are real).

**V11 constraints (check, foreign key, primary key, unique) per table**
```sql
select c.conrelid::regclass::text as table_name,
       count(*) filter (where c.contype = 'c') as checks, count(*) filter (where c.contype = 'f') as fks,
       count(*) filter (where c.contype = 'p') as pks,    count(*) filter (where c.contype = 'u') as uniques
  from pg_constraint c
 where c.conrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace
        and relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes'))
   and c.contype in ('c','f','p','u')
 group by 1 order by 1;
```
Expect 7 rows (checks, fks, pks, uniques): `personal_packing_items` 4,2,1,0; `shared_packing_items` 5,3,1,0; `trip_activities` 10,2,1,1; `trip_poll_options` 2,1,1,2;
`trip_poll_votes` 0,3,1,0; `trip_polls` 3,3,1,1; `trip_tasks` 4,4,1,0.
Named constraints worth a spot check:
```sql
select conname from pg_constraint
 where conname in ('trip_activities_time_order','trip_activities_coords_pair','trip_activities_cost_range','trip_tasks_completed_pair','trip_tasks_assignee_same_trip',
                   'shared_packing_assignee_same_trip','trip_poll_votes_option_same_poll','trip_polls_closed_consistent','trips_destination_coords_pair',
                   'trips_destination_lat_range','trips_destination_lng_range','trips_destination_address_length')
 order by 1;
```
Expect 12 rows.

**V12 triggers and unique indexes**
```sql
select tgrelid::regclass::text as table_name, tgname, case when tgtype & 2 = 2 then 'BEFORE' else 'AFTER' end as timing
  from pg_trigger
 where not tgisinternal
   and tgrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace
        and relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes'))
 order by 1, 2;
```
Expect 8 rows, all BEFORE: `personal_packing_items/personal_packing_set_updated_at`, `shared_packing_items/shared_packing_set_updated_at`, `trip_activities/trip_activities_set_updated_at`,
`trip_poll_options/trip_poll_options_immutable_del`, `.../trip_poll_options_immutable_ins`, `.../trip_poll_options_immutable_upd`, `trip_poll_votes/trip_poll_votes_set_updated_at`,
`trip_tasks/trip_tasks_set_updated_at`.
```sql
select indexname from pg_indexes
 where schemaname = 'public' and indexname in ('personal_packing_template_unique','shared_packing_template_unique') order by 1;
```
Expect 2 rows.

**V13 planning never reaches the money tables (static check)**
```sql
select p.oid::regprocedure::text as signature
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and (p.proname like 'plan\_%' or p.proname in ('add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities',
          'add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item',
          'add_shared_packing_item','update_shared_packing_item','set_shared_packing_packed','delete_shared_packing_item','apply_packing_template',
          'add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote','close_poll','get_poll_results','list_trip_polls','get_trip_plan_summary'))
   and p.prosrc ~* 'public\.(expenses|expense_payers|expense_splits|expense_revisions|repayments|repayment_|trip_category_budgets|trip_member_budgets|trip_member_balances|member_net_minor)';
```
Expect 0 rows. And no existing money function reads the planning tables:
```sql
select p.oid::regprocedure::text as signature from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.prosrc ~* '(trip_activities|estimated_cost_minor)' ;
```
Expect exactly the 6 functions that legitimately touch activities: `add_activity`, `update_activity`, `delete_activity`, `set_activity_completed`, `reorder_activities`, `get_trip_plan_summary`.

## 4. Smoke test as an authenticated user (changes nothing: ends in an error that rolls everything back)

Supabase reads the caller from the `request.jwt.claims` setting; `set local role` makes row security and grants apply as for a real app user.

Step 1, find a test person and trip (run as owner, read-only; pick an ACTIVE trip where the person is an active member):
```sql
select m.user_id, m.trip_id from public.trip_members m join public.trips t on t.id = m.trip_id
 where m.status = 'active' and m.user_id is not null and t.status = 'active' limit 1;
```
Step 2, replace `<UID>` and `<TRIP>` (in both places for `<UID>`) and run the one statement. It does a realistic round trip, then deliberately ends with
`raise exception 'SMOKE_RESULT ...'`, so **the whole statement rolls back and no row is left behind**. The result is the text of that error.
```sql
do $$
declare
  v_trip uuid := '<TRIP>';
  v_act  public.trip_activities;
  v_poll public.trip_polls;
  v_opt  uuid;
  v_res  jsonb;
  v_out  jsonb := '{}'::jsonb;
begin
  perform set_config('request.jwt.claims', '{"sub":"<UID>","role":"authenticated"}', true);
  set local role authenticated;
  v_act := public.add_activity(v_trip, 'smoke activity', current_date);
  perform public.add_task(v_trip, 'smoke task');
  perform public.add_personal_packing_item(v_trip, 'smoke item');
  v_poll := public.create_poll(v_trip, 'smoke poll', array['a', 'b']);
  select o.id into v_opt from public.trip_poll_options o where o.poll_id = v_poll.id order by o.position limit 1;
  v_res := public.cast_vote(v_trip, v_poll.id, v_opt);
  v_out := v_out || jsonb_build_object('activity_version', v_act.version, 'poll_total_votes', v_res -> 'total_votes',
                                       'my_vote_is_first_option', (v_res ->> 'my_option_id') = v_opt::text,
                                       'summary', public.get_trip_plan_summary(v_trip));
  begin
    insert into public.trip_tasks (trip_id, title, created_by) values (v_trip, 'direct', auth.uid());
    v_out := v_out || '{"direct_insert":"ALLOWED - BAD"}';
  exception when insufficient_privilege then v_out := v_out || '{"direct_insert":"denied"}'; end;
  begin
    perform count(*) from public.trip_poll_votes;
    v_out := v_out || '{"votes_table_read":"ALLOWED - BAD"}';
  exception when insufficient_privilege then v_out := v_out || '{"votes_table_read":"denied"}'; end;
  begin
    perform public.plan_context(v_trip, false);
    v_out := v_out || '{"helper_call":"ALLOWED - BAD"}';
  exception when insufficient_privilege then v_out := v_out || '{"helper_call":"denied"}'; end;
  begin
    perform public.add_activity(gen_random_uuid(), 'x', current_date);
    v_out := v_out || '{"unknown_trip":"ALLOWED - BAD"}';
  exception when others then v_out := v_out || jsonb_build_object('unknown_trip', sqlerrm); end;
  raise exception 'SMOKE_RESULT %', v_out::text;
end $$;
```
Expected error text (right after migration, when the project has no planning data; with existing data the summary counts are higher):
`SMOKE_RESULT {"summary": {"polls": {"open": 1, "closed": 0, "awaiting_my_vote": 0}, "tasks": {"open": 1, "completed": 0, "overdue": 0, "assigned_to_me": 0}, "activities": {"total": 1, "completed": 0, "estimated_total_minor": 0}, "shared_packing": {"total": 0, "packed": 0}, "personal_packing": {"total": 1, "packed": 0}}, "direct_insert": "denied", "helper_call": "denied", "unknown_trip": "trip_not_found", "activity_version": 1, "poll_total_votes": 1, "votes_table_read": "denied", "my_vote_is_first_option": true}`
(key order may differ). Any `ALLOWED - BAD` is a failed migration: stop and report.
Then re-run V10: all seven counts must still be 0.

Step 3 (optional), the classic transaction form for one-off read checks (psql / CLI; the editor shows only the last result, so run one query per attempt):
```sql
begin;
set local role anon;
select * from public.trip_activities;          -- expect: ERROR permission denied for table trip_activities
rollback;
```
```sql
begin;
select set_config('request.jwt.claims', '{"sub":"<UID>","role":"authenticated"}', true);
set local role authenticated;
select count(*) from public.trip_poll_votes;   -- expect: ERROR permission denied for table trip_poll_votes
rollback;
```

## 5. After applying
* `notify pgrst, 'reload schema'` is already in #20 and #21; the app talks to PostgREST, so the new functions are visible at once. If a call answers `PGRST202`, run `notify pgrst, 'reload schema';` once more.
* Record the date and the result of Step A, the progress table and V2 to V13 in the private development notes.
* Do not apply any of this to a production project before a staging run of sections 1, 3 and 4 is clean.

## 6. How this runbook was checked
The SQL in sections 1 (pre-flight and progress), 3 and 4 was executed by scratch vitest tests against the PGlite harness: the pre-flight queries against a database built from migrations #1 to #19 only (A1 and A3 returned 0 rows, A2 returned the two #19 signatures), and the progress query after each of the seven files in turn (the numbers in the table above are what it returned). Section 3 and the smoke test ran with all 26 migration files applied, with `auth.uid()` replaced by Supabase's real claims-reading definition. Not verified: behaviour on a real Supabase project (SQL-editor result display, the catalog of a real project, the `avatars` bucket check against real `storage.buckets`).
