-- Migration #30: permanent deletion of a trip by its owner (forward-only; does not touch migrations 1-29; apply only after approval, after #29).
--
-- WHAT IT ADDS
--   * get_trip_deletion_eligibility(trip)  read-only: may this person delete this trip, and if not, why (fixed tokens).
--   * delete_trip(trip, confirm_name)       deletes the whole trip in one transaction, after re-checking every rule under the trip-row lock.
--   * Post-commit cleanup of the trip's cover photo files: trip_cover_cleanups (no grants), list_my_cover_cleanups(), complete_cover_cleanup(),
--     and two extra Storage policies (select + delete) that cover exactly the listed object paths, for the person who deleted the trip, nothing else.
--   * trip_cover_can_upload() now takes a share lock on the trip row, so an upload and a deletion of the same trip are serialised.
--   * upload_within_limits() (from #29) now also counts cover files that are waiting to be cleaned up after a deletion, so skipping the clean-up
--     never frees allowance.
--
-- WHO MAY DELETE (all enforced here, never trusted from the app; docs/TRIP_DELETION_DESIGN.md section 12)
--   The caller created the trip (trips.created_by), is an ACTIVE ADMINISTRATOR of it, and is the ONLY registered person the trip has ever had
--   (no trip_collaboration marker, no other account in trip_members in any status). The trip is active (archived trips must be restored first).
--   Nothing is pending (repayment, reversal or override, join or claim request) and every member's balance is exactly zero.
--   A trip that holds data needs the exact trip name typed (confirm_name_mismatch otherwise). 20 successful deletions per hour per account (#29 counter).
--
-- WHY SIX FOREIGN KEYS CHANGE (and why only six)
--   Deleting a trips row cascades to its child tables. PostgreSQL queues each cascade's own triggers (its foreign-key checks and the next level of
--   cascades) behind the work already queued. So every DIRECT child of trips (trip_members, repayments, invitations, join requests, member events,
--   tasks, packing, polls, ...) is deleted before any "is this member still referenced?" check from the trip_members delete runs, whatever their
--   order. Only GRANDCHILDREN can still exist at that moment: repayment_events and repayment_reversals (both cascade from repayments), whose member
--   references are NO ACTION and NOT DEFERRABLE, so the whole delete was refused (proved in supabase/tests/trip-deletion-prereqs.test.ts). The expense
--   grandchildren (payers, splits, history) already use deferrable keys. Poll votes and options are siblings under a poll, so the same queue order
--   protects them.
--   The 6 foreign keys below become DEFERRABLE INITIALLY IMMEDIATE (ALTER CONSTRAINT; nothing dropped or recreated). INITIALLY IMMEDIATE: every ordinary
--   operation is checked exactly as before, at the end of each statement. Only delete_trip defers these six by name (never SET CONSTRAINTS ALL),
--   deletes the trip, and sets them back to IMMEDIATE before returning, which re-checks them in the same transaction. Each of the six is proved
--   necessary and the six proved sufficient under several cascade orders (supabase/tests/trip-deletion.test.ts). No trigger, policy, RLS rule or
--   append-only protection is disabled or changed. The other 15 member references and the category keys are unchanged (not needed).

do $$
begin
  if to_regprocedure('public.rate_limit_hit(text, integer, integer)') is null then
    raise exception 'Migration #29 (rate limits) must be applied before migration #30.';
  end if;
  if to_regprocedure('public.set_trip_cover_photo(uuid, text)') is null then
    raise exception 'Migration #27 (trip covers) must be applied before migration #30.';
  end if;
  if to_regprocedure('public.delete_trip(uuid, text)') is not null then
    raise exception 'Migration #30 has already been applied (delete_trip exists).';
  end if;
end
$$;

-- 1. The six foreign keys: deferrable, but still checked immediately unless delete_trip defers them by name.
alter table public.repayment_reversals alter constraint repayment_reversals_requested_by_fk deferrable initially immediate;
alter table public.repayment_reversals alter constraint repayment_reversals_requested_for_fk deferrable initially immediate;
alter table public.repayment_reversals alter constraint repayment_reversals_proposer_fk deferrable initially immediate;
alter table public.repayment_reversals alter constraint repayment_reversals_decider_fk deferrable initially immediate;
alter table public.repayment_events alter constraint repayment_events_actor_fk deferrable initially immediate;
alter table public.repayment_events alter constraint repayment_events_represented_fk deferrable initially immediate;

-- 2. Cover files to remove after a deletion has committed (no grants: only the functions below touch it)
create table if not exists public.trip_cover_cleanups (
  object_path text        primary key
                constraint trip_cover_cleanups_path check (object_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]{1,200}$'),
  owner_id    uuid        not null,
  created_at  timestamptz not null default now()
);
alter table public.trip_cover_cleanups enable row level security;
revoke all on table public.trip_cover_cleanups from public, anon, authenticated;

-- 3. Uploads share-lock the trip row, so a cover upload and a deletion of the same trip cannot interleave
create or replace function public.trip_cover_can_upload(p_trip_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_trip_id is null then
    return false;
  end if;
  -- delete_trip holds FOR UPDATE on this row: an upload waits for it, then finds no trip (false); a deletion waits for an upload in flight,
  -- then sees its file and records it for clean-up
  perform 1 from public.trips t where t.id = p_trip_id and t.status = 'active' for share;
  if not found then
    return false;
  end if;
  return public.trip_role_of(p_trip_id, (select auth.uid())) = 'admin'
     and (select count(*) from storage.objects o where o.bucket_id = 'trip-covers' and o.name like p_trip_id::text || '/%') < 4;
end;
$$;
revoke all on function public.trip_cover_can_upload(uuid) from public, anon;
grant execute on function public.trip_cover_can_upload(uuid) to authenticated;

-- 3b. Upload limits (redefines #29's helper, same signature and rights): cover files of DELETED trips that have not been removed from Storage yet
--     still count toward the account's 24-file cover allowance. Without this, a modified app could create a trip, upload four covers, delete the
--     trip and skip the clean-up, over and over, and the files would no longer be counted by anything. A record in trip_cover_cleanups exists exactly
--     as long as its file does (it is cleared only after Storage no longer holds the file), so an honest app, which cleans up at once, never notices.
create or replace function public.upload_within_limits(p_bucket text, p_name text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_n   integer;
begin
  if p_bucket is null or p_bucket not in ('avatars', 'trip-covers') then
    return true; -- other buckets (none today) are not affected by this policy
  end if;
  if v_uid is null then
    return false;
  end if;
  -- one upload at a time per account, so two simultaneous requests cannot both pass the counts below
  perform pg_advisory_xact_lock(hashtextextended('upload:' || v_uid::text, 0));
  if not public.rate_limit_take('upload:' || p_bucket, 20, 3600) then
    return false;
  end if;
  if p_bucket = 'avatars' then
    select count(*) into v_n from storage.objects o where o.bucket_id = 'avatars' and o.name like v_uid::text || '/%';
    return v_n < 8;
  end if;
  select count(*) into v_n
    from public.trip_members m
    join storage.objects o on o.bucket_id = 'trip-covers' and o.name like m.trip_id::text || '/%'
   where m.user_id = v_uid and m.status = 'active' and m.role = 'admin';
  -- plus the files of trips this person deleted that are still waiting to be removed
  v_n := v_n + (select count(*) from public.trip_cover_cleanups c where c.owner_id = v_uid);
  return v_n < 24;
end;
$$;
revoke all on function public.upload_within_limits(text, text) from public, anon;
grant execute on function public.upload_within_limits(text, text) to authenticated;

-- 4. The rules, in one internal place (not callable by the app). Future features that hold data which must survive, or files to clean up,
--    add their blocker here. Assumes the caller is a member (the public functions check that first).
create or replace function public.trip_deletion_state(p_trip_id uuid, p_uid uuid)
returns table (blockers text[], has_data boolean, expense_count integer, repayment_count integer, guest_count integer, plan_item_count integer, budget_set boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_trip public.trips;
  v_b    text[] := array[]::text[];
  v_exp  integer;
  v_rep  integer;
  v_gst  integer;
  v_plan integer;
  v_bud  boolean;
  v_more boolean;
begin
  select t.* into v_trip from public.trips t where t.id = p_trip_id;
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;

  if v_trip.created_by is distinct from p_uid or public.trip_role_of(p_trip_id, p_uid) is distinct from 'admin' then
    v_b := array_append(v_b, 'not_owner');
  end if;
  if v_trip.status <> 'active' then
    v_b := array_append(v_b, 'trip_archived');
  end if;
  if exists (select 1 from public.trip_collaboration c where c.trip_id = p_trip_id)
     or exists (select 1 from public.trip_members m where m.trip_id = p_trip_id and m.user_id is not null and m.user_id <> p_uid) then
    v_b := array_append(v_b, 'collaborative_history');
  end if;
  if exists (select 1 from public.repayments r where r.trip_id = p_trip_id and r.status = 'pending') then
    v_b := array_append(v_b, 'pending_repayments');
  end if;
  if exists (select 1 from public.repayment_reversals v where v.trip_id = p_trip_id and v.status in ('requested', 'override_proposed')) then
    v_b := array_append(v_b, 'pending_reversals');
  end if;
  if exists (select 1 from public.trip_join_requests j where j.trip_id = p_trip_id and j.status = 'pending') then
    v_b := array_append(v_b, 'pending_join_requests');
  end if;
  if exists (select 1 from public.categories c where c.trip_id = p_trip_id) then
    v_b := array_append(v_b, 'unsupported_data'); -- no function creates trip-specific categories; refuse rather than guess
  end if;
  -- balances: the same figures the Balances screen shows (expenses, confirmed repayments, applied reversals)
  if not ('not_owner' = any (v_b)) then
    if exists (select 1 from public.trip_member_balances(p_trip_id) b where b.net_minor <> 0) then
      v_b := array_append(v_b, 'unsettled_balances');
    end if;
  end if;

  select count(*) into v_exp from public.expenses e where e.trip_id = p_trip_id;
  select count(*) into v_rep from public.repayments r where r.trip_id = p_trip_id;
  select count(*) into v_gst from public.trip_members m where m.trip_id = p_trip_id and m.user_id is null;
  select (select count(*) from public.trip_activities a where a.trip_id = p_trip_id)
       + (select count(*) from public.trip_tasks k where k.trip_id = p_trip_id)
       + (select count(*) from public.shared_packing_items s where s.trip_id = p_trip_id)
       + (select count(*) from public.personal_packing_items p where p.trip_id = p_trip_id)
       + (select count(*) from public.trip_polls o where o.trip_id = p_trip_id)
    into v_plan;
  v_bud := v_trip.budget_minor is not null
        or exists (select 1 from public.trip_category_budgets b where b.trip_id = p_trip_id)
        or exists (select 1 from public.trip_member_budgets b where b.trip_id = p_trip_id);
  v_more := exists (select 1 from public.trip_join_requests j where j.trip_id = p_trip_id);

  return query select v_b, (v_exp + v_rep + v_gst + v_plan) > 0 or v_bud or v_more, v_exp, v_rep, v_gst, v_plan, v_bud;
end;
$$;
revoke all on function public.trip_deletion_state(uuid, uuid) from public, anon, authenticated;

-- 5. Read-only eligibility for the screen. A stranger gets trip_not_found, exactly as for a trip that does not exist.
create or replace function public.get_trip_deletion_eligibility(p_trip_id uuid)
returns table (eligible boolean, blockers text[], has_data boolean, expense_count integer, repayment_count integer, guest_count integer, plan_item_count integer, budget_set boolean)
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
    select cardinality(s.blockers) = 0, s.blockers, s.has_data, s.expense_count, s.repayment_count, s.guest_count, s.plan_item_count, s.budget_set
      from public.trip_deletion_state(p_trip_id, v_uid) s;
end;
$$;
revoke all on function public.get_trip_deletion_eligibility(uuid) from public, anon;
grant execute on function public.get_trip_deletion_eligibility(uuid) to authenticated;

-- 6. The deletion
create or replace function public.delete_trip(p_trip_id uuid, p_confirm_name text default null)
returns table (deleted boolean, cleanup_paths text[])
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_trip  public.trips;
  v_state record;
  v_paths text[];
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if public.trip_role_of(p_trip_id, v_uid) is null then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;

  -- the same lock every writer takes first: joins, claims, invitations, expenses, repayments, budgets, plan edits and cover uploads wait for us,
  -- or we wait for them and then re-check against what they committed
  select t.* into v_trip from public.trips t where t.id = p_trip_id for update;
  if not found then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;
  if public.trip_role_of(p_trip_id, v_uid) is null then
    raise exception 'trip_not_found' using errcode = 'P0001';
  end if;

  select * into v_state from public.trip_deletion_state(p_trip_id, v_uid);
  if 'not_owner' = any (v_state.blockers) then
    raise exception 'not_owner' using errcode = 'P0001';
  end if;
  if cardinality(v_state.blockers) > 0 then
    raise exception 'not_deletable' using errcode = 'P0001', detail = array_to_string(v_state.blockers, ',');
  end if;
  if v_state.has_data and p_confirm_name is distinct from v_trip.name then
    raise exception 'confirm_name_mismatch' using errcode = 'P0001';
  end if;

  -- counted only if this transaction commits (#29): 20 successful deletions an hour
  perform public.rate_limit_hit('trip_delete', 20, 3600);

  -- the cover files are removed by the app AFTER this commits (Storage files cannot be removed from SQL); record exactly which ones, for this person
  insert into public.trip_cover_cleanups (object_path, owner_id)
  select o.name, v_uid from storage.objects o
   where o.bucket_id = 'trip-covers' and o.name like p_trip_id::text || '/%'
  on conflict (object_path) do nothing;
  select coalesce(array_agg(c.object_path order by c.object_path), array[]::text[]) into v_paths
    from public.trip_cover_cleanups c where c.owner_id = v_uid and c.object_path like p_trip_id::text || '/%';

  -- only these named constraints, only for the delete, then back to immediate (which re-checks them now)
  set constraints public.repayment_reversals_requested_by_fk, public.repayment_reversals_requested_for_fk, public.repayment_reversals_proposer_fk, public.repayment_reversals_decider_fk, public.repayment_events_actor_fk, public.repayment_events_represented_fk deferred;

  delete from public.trips t where t.id = p_trip_id;

  set constraints public.repayment_reversals_requested_by_fk, public.repayment_reversals_requested_for_fk, public.repayment_reversals_proposer_fk, public.repayment_reversals_decider_fk, public.repayment_events_actor_fk, public.repayment_events_represented_fk immediate;

  return query select true, v_paths;
end;
$$;
revoke all on function public.delete_trip(uuid, text) from public, anon;
grant execute on function public.delete_trip(uuid, text) to authenticated;

-- 7. Post-commit cover clean-up: only the exact paths recorded for the caller, only in trip-covers
create or replace function public.trip_cover_cleanup_allowed(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_name is not null
     and exists (select 1 from public.trip_cover_cleanups c where c.object_path = p_name and c.owner_id = (select auth.uid()));
$$;
revoke all on function public.trip_cover_cleanup_allowed(text) from public, anon;
grant execute on function public.trip_cover_cleanup_allowed(text) to authenticated;

create or replace function public.list_my_cover_cleanups()
returns table (object_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.object_path from public.trip_cover_cleanups c where c.owner_id = (select auth.uid()) order by c.created_at, c.object_path limit 50;
$$;
revoke all on function public.list_my_cover_cleanups() from public, anon;
grant execute on function public.list_my_cover_cleanups() to authenticated;

-- Removes the caller's record for a path, but only once the file is really gone (so a refused or failed Storage delete is retried later). Idempotent.
create or replace function public.complete_cover_cleanup(p_path text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'trip-covers' and o.name = p_path) then
    return false;
  end if;
  delete from public.trip_cover_cleanups c where c.object_path = p_path and c.owner_id = v_uid;
  return true;
end;
$$;
revoke all on function public.complete_cover_cleanup(text) from public, anon;
grant execute on function public.complete_cover_cleanup(text) to authenticated;

-- Storage removes a file with "DELETE ... WHERE name = ... RETURNING", which row-level security also checks against the SELECT policies, so the
-- exact listed paths are also readable by the same person (they could already see this trip's cover before deleting it). Nothing else is.
drop policy if exists trip_covers_select_cleanup on storage.objects;
create policy trip_covers_select_cleanup on storage.objects
  for select to authenticated
  using (bucket_id = 'trip-covers' and public.trip_cover_cleanup_allowed(name));

drop policy if exists trip_covers_delete_cleanup on storage.objects;
create policy trip_covers_delete_cleanup on storage.objects
  for delete to authenticated
  using (bucket_id = 'trip-covers' and public.trip_cover_cleanup_allowed(name));
