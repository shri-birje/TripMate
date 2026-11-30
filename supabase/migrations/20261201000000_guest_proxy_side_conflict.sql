-- TripMate migration 20261201000000: close the "admin acts on both sides" gap for guest corrections (M7 close-out, forward-only)
--
-- WHY: ADR-066 R4a/R4b say no admin ever acts on both sides of the same repayment. Migration #12 enforced that for the recorder, the
-- requester and the parties, but NOT for an admin who had already acted as a proxy for the opposite guest through another action:
--   * an admin who CONFIRMED a repayment for the guest receiver could later request a correction for the guest PAYER (R4a), and
--   * an admin who confirmed for the guest receiver could answer, for the guest payer, a correction asked on the receiver's side (R4b).
-- A correction still needs the other side's agreement, so no balance could move on this alone, but the approved rule was not enforced.
--
-- WHAT: one new internal helper, and the same reversal guard trigger function with two extra checks. Acting for the SAME guest again
-- (for example the admin who confirmed for the guest receiver now asking a correction for that same guest) stays allowed.
-- Nothing else changes: no table, column, policy, privilege or public function, and migration #12 is untouched.
-- STATUS: written and tested locally; NOT applied to the live project until approved.

create or replace function public.repayment_proxy_side_conflict(p_repayment_id uuid, p_caller uuid, p_for uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- true when p_caller has ALREADY acted as a proxy (actor different from the represented member) for the other party of this repayment
  select exists (
    select 1
      from public.repayment_events e
      join public.repayments r on r.id = e.repayment_id
     where e.repayment_id = p_repayment_id
       and e.actor_member_id = p_caller
       and e.represented_member_id <> p_caller
       and e.represented_member_id in (r.from_member_id, r.to_member_id)
       and e.represented_member_id <> p_for
  );
$$;

revoke all on function public.repayment_proxy_side_conflict(uuid, uuid, uuid) from public, anon, authenticated;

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
    v_problem := public.reversal_request_problem(new.trip_id, v_rep.from_member_id, v_rep.to_member_id, v_rep.created_by, new.requested_by, new.requested_for);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'P0001';
    end if;
    -- #13: an admin who already acted for the OPPOSITE party of this repayment (for example confirmed it for the guest receiver) cannot now
    -- represent the guest payer: no admin ever acts on both sides of one repayment (ADR-066, R4a).
    if new.requested_by <> new.requested_for and public.repayment_proxy_side_conflict(new.repayment_id, new.requested_by, new.requested_for) then
      raise exception 'party_cannot_act' using errcode = 'P0001';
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
     or new.requested_at <> old.requested_at or new.reason <> old.reason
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
