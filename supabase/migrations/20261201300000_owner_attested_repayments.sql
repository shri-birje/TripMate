-- TripMate migration 20261201300000 (#16): owner-attested guest repayments and the permanent collaborative marker (M8; forward-only)
--
-- WHY: where one person keeps all the records for guests (a family, friends who do not use the app) the owner cannot settle with a guest:
-- one admin may not act on both sides (ADR-066). This adds a clearly separate, auditable way to record such a settlement, WITHOUT any
-- change to the confirmation rules of a collaborative trip.
--
-- WHAT
--   * repayments.confirmation_basis: 'counterparty' (today's confirmation by the other person) or 'owner_attested'. Immutable. The four
--     states are unchanged: an attested repayment ends 'confirmed' and is ALWAYS labelled as recorded by the owner, never as confirmed by the other person.
--   * trip_collaboration (one row per trip, written ONLY by a trigger): set ONCE, never changed or removed, the moment a trip has two active
--     account holders (invitation, join approval, guest claim, any path). Kept in its own table so the trip row itself (its version and
--     updated_at) is never touched by it. Trips that already had two account holders are backfilled from membership history.
--   * repayment_owner_attest_eligible(): the owner is the only active account holder, an admin, the trip is not archived and has NEVER been collaborative.
--   * create_attested_repayment(): records and attests in one transaction (owner to guest, guest to owner, guest to guest), under the trip lock,
--     with the normal capacity check, invariants and events (repayment.create then repayment.attest).
--   * reverse_attested_repayment(): the owner undoes an attested repayment alone, with a reason, only while still eligible (reversal.request then
--     reversal.owner_apply). After the trip becomes collaborative the normal two-party correction flow applies.
--   * The repayment and reversal guard triggers are re-created with the attested branches; every other rule is exactly as before.
-- STATUS: written and tested locally; NOT applied to the live project until approved.

create table if not exists public.trip_collaboration (
  trip_id             uuid primary key references public.trips (id) on delete cascade,
  collaborative_since timestamptz not null default now()
);
comment on table public.trip_collaboration is 'A row exists once the trip has first had two active account holders. Written only by a trigger, never changed, never removed (except with the whole trip). After that the owner can never again attest repayments alone.';

alter table public.trip_collaboration enable row level security;
revoke all on public.trip_collaboration from public, anon, authenticated;
grant select on public.trip_collaboration to authenticated;
drop policy if exists trip_collaboration_select on public.trip_collaboration;
create policy trip_collaboration_select on public.trip_collaboration for select to authenticated using (public.is_trip_member(trip_id));

alter table public.repayments add column if not exists confirmation_basis text not null default 'counterparty';
alter table public.repayments drop constraint if exists repayments_confirmation_basis_values;
alter table public.repayments add constraint repayments_confirmation_basis_values check (confirmation_basis in ('counterparty', 'owner_attested'));
comment on column public.repayments.confirmation_basis is 'How it was confirmed: by the other person (counterparty) or recorded by the trip owner alone (owner_attested). Immutable.';

alter table public.repayment_reversals add column if not exists owner_applied boolean not null default false;
comment on column public.repayment_reversals.owner_applied is 'True when the trip owner undid an owner-attested repayment alone. Immutable.';

alter table public.repayment_events drop constraint if exists repayment_events_action_values;
alter table public.repayment_events add constraint repayment_events_action_values check (action in (
  'repayment.create', 'repayment.confirm', 'repayment.reject', 'repayment.cancel', 'repayment.attest',
  'reversal.request', 'reversal.remind', 'reversal.acknowledge', 'reversal.decline', 'reversal.withdraw',
  'reversal.override_propose', 'reversal.override_approve', 'reversal.override_refuse', 'reversal.apply', 'reversal.owner_apply'));

-- ---------------------------------------------------------------------------
-- The permanent collaborative marker
-- ---------------------------------------------------------------------------
create or replace function public.trips_mark_collaborative()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.trip_members m where m.trip_id = new.trip_id and m.status = 'active' and m.user_id is not null) >= 2 then
    insert into public.trip_collaboration (trip_id) values (new.trip_id) on conflict (trip_id) do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.trips_mark_collaborative() from public, anon, authenticated;

drop trigger if exists trip_members_mark_collaborative on public.trip_members;
create trigger trip_members_mark_collaborative
  after insert or update of user_id, status on public.trip_members
  for each row execute function public.trips_mark_collaborative();

-- Permanent: a row can never be changed, and can only disappear with the whole trip.
create or replace function public.trip_collaboration_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old; -- the automatic cascade when a whole trip is removed
  end if;
  raise exception 'collaborative_marker_permanent' using errcode = 'P0001';
end;
$$;

revoke all on function public.trip_collaboration_guard() from public, anon, authenticated;

drop trigger if exists trip_collaboration_guard on public.trip_collaboration;
create trigger trip_collaboration_guard
  before update or delete on public.trip_collaboration
  for each row execute function public.trip_collaboration_guard();

-- Backfill from membership history: every trip that has EVER had two different account holders (former members stay in trip_members).
insert into public.trip_collaboration (trip_id, collaborative_since)
select u.trip_id, (array_agg(u.first_joined order by u.first_joined))[2]
  from (select m.trip_id, m.user_id, min(m.joined_at) as first_joined
          from public.trip_members m where m.user_id is not null group by m.trip_id, m.user_id) u
 group by u.trip_id
having count(*) >= 2
on conflict (trip_id) do nothing;

-- ---------------------------------------------------------------------------
-- Eligibility (read-only; callers hold the trip lock)
-- ---------------------------------------------------------------------------
create or replace function public.repayment_owner_attest_eligible(p_trip_id uuid, p_member_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.trips t where t.id = p_trip_id and t.status <> 'archived')
     and not exists (select 1 from public.trip_collaboration c where c.trip_id = p_trip_id)
     and public.member_is_active_admin(p_trip_id, p_member_id)
     and (select count(*) from public.trip_members m where m.trip_id = p_trip_id and m.status = 'active' and m.user_id is not null) = 1;
$$;

revoke all on function public.repayment_owner_attest_eligible(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The guard triggers, re-created with the attested branches (same names, same attachment)
-- ---------------------------------------------------------------------------
create or replace function public.repayments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_problem  text;
  v_capacity bigint;
  v_status   text;
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old; -- the automatic cascade when a whole trip is removed
    end if;
    raise exception 'repayments cannot be deleted' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.version <> 1 then
      raise exception 'repayment_transition_invalid' using errcode = 'P0001';
    end if;
    select t.status into v_status from public.trips t where t.id = new.trip_id;
    if v_status = 'archived' then
      raise exception 'trip_archived' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.trip_members m
                where m.trip_id = new.trip_id and m.id in (new.from_member_id, new.to_member_id, new.created_by) and m.status <> 'active') then
      raise exception 'member_not_active' using errcode = 'P0001';
    end if;
    -- #16: an owner-attested repayment is allowed only while the trip is owner-managed (one account holder, never collaborative).
    if new.confirmation_basis = 'owner_attested' and not public.repayment_owner_attest_eligible(new.trip_id, new.created_by) then
      raise exception 'attestation_not_available' using errcode = 'P0001';
    end if;
    -- R1: the recorder is the payer, or an admin for a guest payer who is not the receiver.
    if new.created_by <> new.from_member_id and new.confirmation_basis = 'counterparty' then
      if not (exists (select 1 from public.trip_members m where m.id = new.from_member_id and m.user_id is null)
              and public.member_is_active_admin(new.trip_id, new.created_by)
              and new.created_by <> new.to_member_id) then
        raise exception 'not_allowed' using errcode = 'P0001';
      end if;
    end if;
    v_capacity := public.repayment_capacity(new.trip_id, new.from_member_id, new.to_member_id);
    if new.amount_minor > v_capacity then
      raise exception 'repayment_exceeds_outstanding' using errcode = 'P0001', detail = 'max_minor=' || v_capacity::text;
    end if;
    new.created_at := now(); -- the database's clock, never the caller's
    return new;
  end if;

  -- UPDATE: only pending -> confirmed | rejected | cancelled, once, with nothing else changed.
  if old.status <> 'pending' then
    raise exception 'repayment_transition_invalid' using errcode = 'P0001';
  end if;
  if new.status not in ('confirmed', 'rejected', 'cancelled')
     or new.id <> old.id or new.trip_id <> old.trip_id or new.from_member_id <> old.from_member_id
     or new.to_member_id <> old.to_member_id or new.amount_minor <> old.amount_minor or new.method <> old.method
     or new.note is distinct from old.note or new.created_by <> old.created_by or new.created_at <> old.created_at
     or new.confirmation_basis <> old.confirmation_basis
     or new.version <> old.version + 1 then
    raise exception 'repayment_transition_invalid' using errcode = 'P0001';
  end if;

  if old.confirmation_basis = 'owner_attested' then
    -- #16: only the attesting owner, only to confirmed, only while still eligible; the normal confirmation rules do not apply to it
    if new.status <> 'confirmed' or new.decided_by <> old.created_by or not public.repayment_owner_attest_eligible(old.trip_id, new.decided_by) then
      raise exception 'attestation_not_available' using errcode = 'P0001';
    end if;
    v_problem := null;
  elsif new.status in ('confirmed', 'rejected') then
    v_problem := public.repayment_decide_problem(old.trip_id, old.from_member_id, old.to_member_id, old.created_by, new.decided_by);
  else
    v_problem := public.repayment_cancel_problem(old.trip_id, old.from_member_id, old.to_member_id, old.created_by, new.decided_by);
  end if;
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'P0001';
  end if;

  if new.status = 'confirmed' then
    if exists (select 1 from public.trip_members m
                where m.trip_id = old.trip_id and m.id in (old.from_member_id, old.to_member_id) and m.status <> 'active') then
      raise exception 'member_not_active' using errcode = 'P0001';
    end if;
    -- Revalidation against the REAL confirmed balances now (this row is still pending, so it is not in them yet).
    if new.amount_minor > greatest(0, -public.member_net_minor(old.trip_id, old.from_member_id))
       or new.amount_minor > greatest(0, public.member_net_minor(old.trip_id, old.to_member_id)) then
      raise exception 'repayment_exceeds_outstanding' using errcode = 'P0001',
        detail = 'max_minor=' || least(greatest(0, -public.member_net_minor(old.trip_id, old.from_member_id)),
                                         greatest(0, public.member_net_minor(old.trip_id, old.to_member_id)))::text;
    end if;
  end if;
  new.decided_at := now();
  return new;
end;
$$;

revoke all on function public.repayments_guard() from public, anon, authenticated;

create or replace function public.repayment_reversals_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rep       public.repayments;
  v_problem   text;
  v_status    text;
  v_counter   uuid;
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'repayment_reversals cannot be deleted' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    select * into v_rep from public.repayments r where r.id = new.repayment_id and r.trip_id = new.trip_id;
    if not found or v_rep.status <> 'confirmed' then
      raise exception 'repayment_not_confirmed' using errcode = 'P0001';
    end if;
    if new.status <> 'requested' or new.version <> 1 or new.is_override then
      raise exception 'reversal_transition_invalid' using errcode = 'P0001';
    end if;
    select t.status into v_status from public.trips t where t.id = new.trip_id;
    if v_status = 'archived' then
      raise exception 'trip_archived' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.repayment_reversals v where v.repayment_id = new.repayment_id and v.status = 'applied') then
      raise exception 'reversal_already_applied' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.repayment_reversals v where v.repayment_id = new.repayment_id and v.status in ('requested', 'override_proposed')) then
      raise exception 'reversal_already_open' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.trip_members m where m.trip_id = new.trip_id and m.id in (new.requested_by, new.requested_for) and m.status <> 'active') then
      raise exception 'member_not_active' using errcode = 'P0001';
    end if;
    if new.owner_applied then
      -- #16: the owner undoing an owner-attested repayment while the trip is still owner-managed
      if not public.repayment_owner_attest_eligible(new.trip_id, new.requested_by) or v_rep.confirmation_basis <> 'owner_attested' then
        raise exception 'attestation_not_available' using errcode = 'P0001';
      end if;
    else
      v_problem := public.reversal_request_problem(new.trip_id, v_rep.from_member_id, v_rep.to_member_id, v_rep.created_by, new.requested_by, new.requested_for);
      if v_problem is not null then
        raise exception '%', v_problem using errcode = 'P0001';
      end if;
      -- #13: an admin who already acted for the OPPOSITE party of this repayment (for example confirmed it for the guest receiver) cannot now
      -- represent the guest payer: no admin ever acts on both sides of one repayment (ADR-066, R4a).
      if new.requested_by <> new.requested_for and public.repayment_proxy_side_conflict(new.repayment_id, new.requested_by, new.requested_for) then
        raise exception 'party_cannot_act' using errcode = 'P0001';
      end if;
    end if;
    new.requested_at := now();
    return new;
  end if;

  -- UPDATE
  if old.status not in ('requested', 'override_proposed') then
    raise exception 'reversal_not_open' using errcode = 'P0001';
  end if;
  if new.id <> old.id or new.trip_id <> old.trip_id or new.repayment_id <> old.repayment_id
     or new.requested_by <> old.requested_by or new.requested_for <> old.requested_for
     or new.requested_at <> old.requested_at or new.reason <> old.reason or new.owner_applied <> old.owner_applied
     or new.version <> old.version + 1 then
    raise exception 'reversal_transition_invalid' using errcode = 'P0001'; -- requested_for in particular can never change
  end if;
  select * into v_rep from public.repayments r where r.id = old.repayment_id;
  v_counter := case when old.requested_for = v_rep.from_member_id then v_rep.to_member_id else v_rep.from_member_id end;

  if new.status = 'override_proposed' then
    if old.status <> 'requested' then
      raise exception 'reversal_transition_invalid' using errcode = 'P0001';
    end if;
    if not public.member_is_active_admin(old.trip_id, new.override_proposed_by)
       or exists (select 1 from public.repayment_participants(old.repayment_id) p where p.member_id = new.override_proposed_by) then
      raise exception 'party_cannot_act' using errcode = 'P0001'; -- an admin who took part may never override
    end if;
    v_problem := public.repayment_override_problem(old.id);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'P0001';
    end if;
    new.override_proposed_at := now();
  elsif old.owner_applied then
    -- #16: applied at once by the owner who asked, while the trip is still owner-managed
    if new.status <> 'applied' or new.is_override or new.decided_by <> old.requested_by
       or not public.repayment_owner_attest_eligible(old.trip_id, new.decided_by) or v_rep.confirmation_basis <> 'owner_attested' then
      raise exception 'attestation_not_available' using errcode = 'P0001';
    end if;
    new.decided_at := now();
  elsif new.status in ('applied', 'declined') and not new.is_override then
    -- acknowledgement or decline: the counterparty, or an R4b proxy for a guest counterparty
    v_problem := public.reversal_respond_problem(old.trip_id, v_rep.from_member_id, v_rep.to_member_id, v_rep.created_by, old.requested_by, old.requested_for, new.decided_by);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'P0001';
    end if;
    -- #13: the same rule for answering (R4b): an admin who already acted for the other party cannot answer for the guest counterparty.
    if new.decided_by <> v_counter and public.repayment_proxy_side_conflict(old.repayment_id, new.decided_by, v_counter) then
      raise exception 'party_cannot_act' using errcode = 'P0001';
    end if;
    new.decided_at := now();
  elsif new.status = 'withdrawn' then
    if new.decided_by <> old.requested_by then
      raise exception 'not_allowed' using errcode = 'P0001';
    end if;
    new.decided_at := now();
  elsif new.status in ('applied', 'override_refused') then
    -- override approval or refusal: a SECOND independent admin, never the proposer, never a participant
    if old.status <> 'override_proposed' or (new.status = 'applied' and not new.is_override) then
      raise exception 'reversal_transition_invalid' using errcode = 'P0001';
    end if;
    if new.decided_by = old.override_proposed_by then
      raise exception 'override_proposer_cannot_approve' using errcode = 'P0001';
    end if;
    if not public.member_is_active_admin(old.trip_id, new.decided_by) then
      raise exception 'not_admin' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.repayment_participants(old.repayment_id) p where p.member_id = new.decided_by) then
      raise exception 'party_cannot_act' using errcode = 'P0001';
    end if;
    if new.status = 'applied' then
      v_problem := public.repayment_override_problem(old.id); -- evaluated AGAIN at approval
      if v_problem is not null then
        raise exception '%', v_problem using errcode = 'P0001';
      end if;
    end if;
    new.decided_at := now();
  else
    raise exception 'reversal_transition_invalid' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.repayment_reversals_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- create_attested_repayment(): record and attest in one transaction.
-- ---------------------------------------------------------------------------
create or replace function public.create_attested_repayment(
  p_trip_id        uuid,
  p_repayment_id   uuid,
  p_from_member_id uuid,
  p_to_member_id   uuid,
  p_amount_minor   bigint,
  p_method         text,
  p_note           text default null
)
returns table (repayment_id uuid, version int, status text, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid      uuid := (select auth.uid());
  v_ctx      record;
  v_existing public.repayments;
  v_from     public.trip_members;
  v_to       public.trip_members;
  v_note     text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, true, false); -- an admin; the trip row is locked; archived refused
  if not public.repayment_owner_attest_eligible(p_trip_id, v_ctx.caller_member_id) then
    raise exception 'attestation_not_available' using errcode = 'P0001';
  end if;

  select * into v_existing from public.repayments r where r.id = p_repayment_id;
  if found and v_existing.trip_id = p_trip_id then
    select * into v_existing from public.repayments r where r.id = p_repayment_id and r.trip_id = p_trip_id for update;
  end if;
  if found then
    if v_existing.trip_id = p_trip_id and v_existing.confirmation_basis = 'owner_attested' and v_existing.from_member_id = p_from_member_id
       and v_existing.to_member_id = p_to_member_id and v_existing.amount_minor = p_amount_minor and v_existing.method = p_method
       and v_existing.note is not distinct from nullif(btrim(coalesce(p_note, '')), '') and v_existing.created_by = v_ctx.caller_member_id then
      return query select v_existing.id, v_existing.version, v_existing.status, false; -- a retry
      return;
    end if;
    raise exception 'repayment_id_taken' using errcode = 'P0001';
  end if;

  if p_from_member_id is null or p_to_member_id is null or p_from_member_id = p_to_member_id
     or p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 1000000000000
     or p_method is null or p_method not in ('upi', 'cash', 'bank', 'other') then
    raise exception 'invalid_repayment' using errcode = 'P0001';
  end if;
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'invalid_repayment' using errcode = 'P0001';
  end if;
  select * into v_from from public.trip_members m where m.id = p_from_member_id and m.trip_id = p_trip_id;
  if not found or v_from.status <> 'active' then
    raise exception 'member_not_active' using errcode = 'P0001';
  end if;
  select * into v_to from public.trip_members m where m.id = p_to_member_id and m.trip_id = p_trip_id;
  if not found or v_to.status <> 'active' then
    raise exception 'member_not_active' using errcode = 'P0001';
  end if;

  -- the guard re-checks eligibility and the capacity (including reservations) on insert, and the balances again on confirmation
  insert into public.repayments (id, trip_id, from_member_id, to_member_id, amount_minor, method, note, created_by, confirmation_basis)
  values (p_repayment_id, p_trip_id, p_from_member_id, p_to_member_id, p_amount_minor, p_method, v_note, v_ctx.caller_member_id, 'owner_attested');
  insert into public.repayment_events (trip_id, repayment_id, action, from_status, to_status, actor_member_id, represented_member_id)
  values (p_trip_id, p_repayment_id, 'repayment.create', null, 'pending', v_ctx.caller_member_id, p_from_member_id);

  update public.repayments r
     set status = 'confirmed', decided_by = v_ctx.caller_member_id, decided_at = now(), version = r.version + 1
   where r.id = p_repayment_id;
  insert into public.repayment_events (trip_id, repayment_id, action, from_status, to_status, actor_member_id, represented_member_id, reason)
  values (p_trip_id, p_repayment_id, 'repayment.attest', 'pending', 'confirmed', v_ctx.caller_member_id, p_to_member_id, 'owner_attested');

  return query select p_repayment_id, 2, 'confirmed'::text, true;
end;
$$;

revoke all on function public.create_attested_repayment(uuid, uuid, uuid, uuid, bigint, text, text) from public, anon;
grant execute on function public.create_attested_repayment(uuid, uuid, uuid, uuid, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- reverse_attested_repayment(): the owner undoes an owner-attested repayment alone, with a reason, while the trip is still owner-managed.
-- ---------------------------------------------------------------------------
create or replace function public.reverse_attested_repayment(
  p_trip_id      uuid,
  p_repayment_id uuid,
  p_reversal_id  uuid,
  p_reason       text
)
returns table (reversal_id uuid, version int, status text, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid    uuid := (select auth.uid());
  v_ctx    record;
  v_r      public.repayments;
  v_v      public.repayment_reversals;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_for    uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, true, false);
  if not public.repayment_owner_attest_eligible(p_trip_id, v_ctx.caller_member_id) then
    raise exception 'attestation_not_available' using errcode = 'P0001';
  end if;

  select * into v_r from public.repayments r where r.id = p_repayment_id and r.trip_id = p_trip_id for update;
  if not found then
    raise exception 'repayment_not_found' using errcode = 'P0001';
  end if;

  select * into v_v from public.repayment_reversals x where x.id = p_reversal_id;
  if found and v_v.trip_id = p_trip_id then
    select * into v_v from public.repayment_reversals x where x.id = p_reversal_id and x.trip_id = p_trip_id for update;
  end if;
  if found then
    if v_v.repayment_id = p_repayment_id and v_v.owner_applied and v_v.requested_by = v_ctx.caller_member_id and v_v.reason = v_reason then
      return query select v_v.id, v_v.version, v_v.status, false; -- a retry
      return;
    end if;
    raise exception 'reversal_id_taken' using errcode = 'P0001';
  end if;

  if char_length(v_reason) not between 1 and 200 then
    raise exception 'reversal_reason_required' using errcode = 'P0001';
  end if;
  if v_r.status <> 'confirmed' or v_r.confirmation_basis <> 'owner_attested' then
    raise exception 'repayment_not_confirmed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.repayment_reversals x where x.repayment_id = p_repayment_id and x.status = 'applied') then
    raise exception 'reversal_already_applied' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.repayment_reversals x where x.repayment_id = p_repayment_id and x.status in ('requested', 'override_proposed')) then
    raise exception 'reversal_already_open' using errcode = 'P0001';
  end if;
  v_for := v_r.from_member_id;

  insert into public.repayment_reversals (id, trip_id, repayment_id, requested_by, requested_for, reason, owner_applied)
  values (p_reversal_id, p_trip_id, p_repayment_id, v_ctx.caller_member_id, v_for, v_reason, true);
  insert into public.repayment_events (trip_id, repayment_id, reversal_id, action, from_status, to_status, actor_member_id, represented_member_id, reason)
  values (p_trip_id, p_repayment_id, p_reversal_id, 'reversal.request', null, 'requested', v_ctx.caller_member_id, v_for, v_reason);

  update public.repayment_reversals x
     set status = 'applied', decided_by = v_ctx.caller_member_id, decided_at = now(), version = x.version + 1
   where x.id = p_reversal_id;
  insert into public.repayment_events (trip_id, repayment_id, reversal_id, action, from_status, to_status, actor_member_id, represented_member_id, reason)
  values (p_trip_id, p_repayment_id, p_reversal_id, 'reversal.owner_apply', 'requested', 'applied', v_ctx.caller_member_id, v_for, 'owner_attested');

  return query select p_reversal_id, 2, 'applied'::text, true;
end;
$$;

revoke all on function public.reverse_attested_repayment(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.reverse_attested_repayment(uuid, uuid, uuid, text) to authenticated;
