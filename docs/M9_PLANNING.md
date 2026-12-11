# M9 Trip planning: database and core contract

Itinerary, packing (personal + shared), travel tasks, group polls, Plan hub summary. Written for the UI agents. Core helpers live in
`packages/core/src/plan*.ts` (exported from `@tripmate/core`); DB in migrations #20 to #26 below (seven migrations). LOCAL ONLY until approved.

## Migration order
`...20261209100000_trip_destination_place` (#20) -> `20261210100000_onboarding_state` (#21) -> `20261210200000_plan_itinerary` (#22; also defines private `plan_context`) -> `20261210210000_plan_packing` (#23; also `plan_check_assignee`) -> `20261210220000_plan_tasks` (#24) -> `20261210230000_plan_polls` (#25) -> `20261210235000_plan_summary` (#26).

## Permission matrix (enforced in the database)
| Action | Who |
|---|---|
| Read itinerary, shared packing, tasks, polls/results, summary | any ACTIVE member of that trip |
| Read personal packing | the owner only, while still an active member (admins cannot see others') |
| Create / edit / complete / reorder (activities, shared packing, tasks), personal packing CRUD | any active member (guest rows have no login, so cannot act) |
| Delete activity / shared packing item / task | creator or trip admin |
| Create poll | any active member |
| Vote | active REGISTERED member, only own vote (auth.uid()), only while poll open |
| Close poll | poll creator or trip admin; no reopen |
| Any write when `trips.status = 'archived'` | nobody (`trip_archived`) |
| Anything for non-members, former (left/removed) members, anon | nothing (`trip_not_found`, or `permission denied` for anon) |

Assigning (shared packing item / task) needs a member of the SAME trip who is ACTIVE at assignment time (guests may be assigned). Keeping an existing assignee who later left is allowed; assigning a non-active member is `invalid_assignee`.

## Conventions
- All writes are RPCs called with named args (`p_...`); tables are SELECT-only for `authenticated` (RLS: `is_trip_member`). Votes table has NO client access.
- **Vote privacy (do not call polls anonymous):** individual vote rows are never readable by clients (no policy, no grant) and results expose only per-option counts, totals and the caller's own vote. In a small group the totals can still reveal how a member voted (in a two-person trip, one vote for an option and the viewer's own choice identify the other's). Describe polls as "individual votes are not shown to other members", never as anonymous.
- Table-returning RPCs return the full row (snake_case, bigint as JSON number, `time` as `"HH:MM:SS"`, `date` as `"YYYY-MM-DD"`, timestamps ISO). `delete_*` return `true`.
- Optimistic concurrency: `p_expected_version`; stale -> `version_conflict` (DETAIL = current version).
- Errors are `raise exception '<token>'` (SQLSTATE P0001 unless noted): `not_authenticated` (28000), `trip_not_found` (non-member / former / unknown trip, generic), `trip_archived`, `not_found` (item missing OR belongs to another trip: same answer), `poll_not_found`, `option_not_found`, `version_conflict`, `not_allowed` (member but not creator/admin), `invalid_assignee`, `invalid_template`, `invalid_options`, `reorder_mismatch`, `limit_reached`, `invalid_request`. Bad field values raise `check_violation` 23514 with the constraint name (e.g. `trip_activities_title_length`, `..._time_order`, `..._coords_pair`, `..._cost_range`); the app should validate first with the core zod schemas.
- Limits: 500 activities/trip, 300 packing items per personal list / shared list, 500 tasks/trip, 100 polls/trip.
- Money: `estimated_cost_minor` is an ESTIMATE in the trip's own currency (`trips.currency`), 0..10^12. Planning never writes to expenses/balances/repayments (tested byte-for-byte).
- Times are local wall-clock `time` (no time zone). Activity dates may be outside the trip dates; nothing is deleted or hidden when trip dates change: use `groupActivitiesByDay` (flags `outsideTrip`).

## Tables (read via `.from(...).select()`)
- `trip_activities(id, trip_id, title, activity_date, start_time, end_time, location, address, lat, lng, notes, estimated_cost_minor, completed, sort_order, created_by, created_at, updated_at, version)`
- `personal_packing_items(id, trip_id, user_id, name, quantity, category, packed, sort_order, template_key, created_at, updated_at)`
- `shared_packing_items(id, trip_id, name, quantity, category, packed, assigned_member_id, sort_order, template_key, created_by, created_at, updated_at, version)`
- `trip_tasks(id, trip_id, title, description, assigned_member_id, due_date, completed, completed_at, created_by, created_at, updated_by, updated_at, version)` (join `trip_members` via `assigned_member_id` for name/status; use `assigneeLabel`)
- `trip_polls(id, trip_id, question, status, created_by, created_at, closed_at, closed_by)`, `trip_poll_options(id, poll_id, label, position)`. Prefer `list_trip_polls` for results.
Order lists by `sort_order, created_at` (activities also by `activity_date`).

## RPCs (all `authenticated`; arg order = declaration order)
Itinerary
- `add_activity(p_trip_id uuid, p_title text, p_activity_date date, p_start_time time=null, p_end_time time=null, p_location text=null, p_address text=null, p_lat float8=null, p_lng float8=null, p_notes text=null, p_estimated_cost_minor bigint=null) -> trip_activities` (appended at end of its day). Core: `addActivityRpcArgs`.
- `update_activity(p_trip_id, p_activity_id, p_expected_version int, p_title, p_activity_date, ...same optionals) -> row` full replace; changing the date moves it to the end of the new day. Core: `updateActivityRpcArgs`.
- `delete_activity(p_trip_id, p_activity_id) -> boolean` creator/admin.
- `set_activity_completed(p_trip_id, p_activity_id, p_completed boolean) -> row`.
- `reorder_activities(p_trip_id, p_activity_date date, p_ordered_ids uuid[]) -> setof row` (the day's rows in new order). The list must be exactly that day's ids else `reorder_mismatch`. Core: `moveId`.

Packing
- `add_personal_packing_item(p_trip_id, p_name, p_quantity int=1, p_category text=null)`, `update_personal_packing_item(p_trip_id, p_item_id, p_name, p_quantity=1, p_category=null)`, `set_personal_packing_packed(p_trip_id, p_item_id, p_packed)`, `delete_personal_packing_item(p_trip_id, p_item_id) -> boolean`. Own items only (others' ids give `not_found`).
- `add_shared_packing_item(p_trip_id, p_name, p_quantity=1, p_category=null, p_assigned_member_id uuid=null)`, `update_shared_packing_item(p_trip_id, p_item_id, p_expected_version, p_name, p_quantity=1, p_category=null, p_assigned_member_id=null)` (full replace; null = unassigned), `set_shared_packing_packed(p_trip_id, p_item_id, p_packed)`, `delete_shared_packing_item(p_trip_id, p_item_id) -> boolean` creator/admin.
- `apply_packing_template(p_trip_id, p_scope 'personal'|'shared', p_template_key 'general'|'beach'|'trekking'|'international', p_items jsonb) -> int` (number inserted). `p_items` = `[{key,name,quantity,category}]`, every key `"<template>.<slug>"`. Items whose key already exists for that owner/trip are skipped (idempotent). Never automatic. Deleting a template item then re-applying brings it back. Core: `PACKING_TEMPLATES`, `applyTemplateRpcArgs`, `missingTemplateItems`.

Tasks
- `add_task(p_trip_id, p_title, p_description=null, p_assigned_member_id=null, p_due_date date=null)`, `update_task(p_trip_id, p_task_id, p_expected_version, p_title, p_description=null, p_assigned_member_id=null, p_due_date=null)` (full replace), `set_task_completed(p_trip_id, p_task_id, p_completed) -> row` (sets/clears `completed_at`), `delete_task(p_trip_id, p_task_id) -> boolean` creator/admin. Overdue is computed client-side: `isTaskOverdue(task, todayIso)`.

Polls (result object = `PollResultRow` in core)
- `create_poll(p_trip_id, p_question, p_options text[]) -> trip_polls row` (2..10 unique non-blank labels, immutable afterwards, enforced by triggers).
- `cast_vote(p_trip_id, p_poll_id, p_option_id) -> result` upsert for the caller; change allowed while open; `poll_closed` / `trip_archived` otherwise. Safe under concurrency (poll row locked FOR SHARE; PK `(poll_id,user_id)`).
- `close_poll(p_trip_id, p_poll_id) -> result` (idempotent).
- `get_poll_results(p_trip_id, p_poll_id) -> jsonb`, `list_trip_polls(p_trip_id) -> jsonb[]` (newest first). Result: `{poll_id, question, status, created_by, created_at, closed_at, options:[{option_id,label,position,votes}], total_votes, my_option_id, eligible_voters, eligible_voted}`. `total_votes` includes former members' votes (never changes retroactively); `eligible_*` = ACTIVE registered members now. Nobody sees who voted for what. Core: `pollView`, `votePercentages` (sum to 100).

Summary
- `get_trip_plan_summary(p_trip_id, p_today date=current_date) -> jsonb` = `TripPlanSummary`: `{activities:{total,completed,estimated_total_minor}, personal_packing:{total,packed} (caller's own), shared_packing:{total,packed}, tasks:{open,overdue,assigned_to_me,completed}, polls:{open,closed,awaiting_my_vote}}`. Pass the user's local today.

## Deviations / notes
- Validation errors for text/number fields surface as `check_violation` (constraint names), not custom tokens.
- Security-audit tests: the "caller identified via auth.uid()" check also accepts `public.plan_context(` (which calls `auth.uid()`); the five audit allow-lists include `PLAN_CALLABLE_FUNCTIONS` from `supabase/tests/plan-fixture.ts`. `complete_onboarding` (other agent) must be added to those lists by its owner.
- PGlite cannot truly interleave connections; concurrent votes are tested with `Promise.all` plus the PK/lock design.

## Post-migration verification (read-only, run in the SQL editor)
```sql
-- 1. tables exist, RLS on
select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
 order by 1;                                   -- 7 rows, relrowsecurity = true for all
-- 2. no anon/public table privileges; authenticated has SELECT only (votes: none)
select table_name, grantee, privilege_type from information_schema.role_table_grants
 where table_schema = 'public' and table_name in ('trip_activities','personal_packing_items','shared_packing_items','trip_tasks','trip_polls','trip_poll_options','trip_poll_votes')
   and grantee in ('anon','authenticated','PUBLIC') order by 1,2,3;   -- only authenticated/SELECT, none for trip_poll_votes
-- 3. every planning function is SECURITY DEFINER with an empty search_path
select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and (p.proname like 'plan\_%' or p.proname in ('add_activity','update_activity','delete_activity','set_activity_completed','reorder_activities',
   'add_personal_packing_item','update_personal_packing_item','set_personal_packing_packed','delete_personal_packing_item','add_shared_packing_item','update_shared_packing_item',
   'set_shared_packing_packed','delete_shared_packing_item','apply_packing_template','add_task','update_task','set_task_completed','delete_task','create_poll','cast_vote',
   'close_poll','get_poll_results','list_trip_polls','get_trip_plan_summary','trip_poll_options_immutable'))
 order by 1;                                   -- prosecdef true (except the trigger fn), proconfig = {search_path=""}
-- 4. no anon/PUBLIC execute on them (expect 0 rows)
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and (p.proname like 'plan\_%' or p.proname in ('add_activity','cast_vote','close_poll','create_poll','get_trip_plan_summary','apply_packing_template'))
   and (has_function_privilege('anon', p.oid, 'execute') or p.proacl is null or p.proacl::text like '%=X/%');
-- 5. helpers closed to signed-in users (expect false x3)
select has_function_privilege('authenticated', 'public.plan_context(uuid, boolean)', 'execute'),
       has_function_privilege('authenticated', 'public.plan_check_assignee(uuid, uuid)', 'execute'),
       has_function_privilege('authenticated', 'public.plan_poll_result(uuid, uuid)', 'execute');
-- 6. policies
select tablename, policyname, cmd from pg_policies where schemaname = 'public' and tablename like any (array['trip\_activities','%packing%','trip\_tasks','trip\_poll%']) order by 1,2;  -- select policies only; none on trip_poll_votes
```
