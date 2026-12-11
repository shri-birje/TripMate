-- Migration #28: the general invitation link is always valid for 7 days (forward-only; does not touch migrations 1-27; apply only after approval).
--
--   * create_invite() (same signature) now ignores p_expires_in_hours for the GENERAL link and always sets expires_at = now() + 7 days. The 7 days
--     are enforced here, on the server, not only by the screen.
--   * A guest's one-time CLAIM link is NOT changed: it keeps the caller's validated duration (1 to 720 hours, default 168) and its single-use,
--     show-once rules.
--   * Existing invitations are not modified: a general link created earlier keeps its own expiry until it expires or is revoked.
--   * Everything else (administrator only, one reusable general link per trip, refusal while a valid one exists, replacement after expiry, token
--     encryption in the vault, revoke, administrator approval of join requests) is exactly as in migration 20261123100000.

create or replace function public.create_invite(
  p_trip_id          uuid,
  p_claim_member_id  uuid default null,
  p_expires_in_hours int  default 168
)
returns table (invite_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_ctx     record;
  v_target  public.trip_members;
  v_token   text;
  v_id      uuid;
  v_secret  uuid;
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select * into v_ctx from public.member_change_context(p_trip_id, v_uid, true, false);

  -- the general link is ALWAYS valid for 7 days: the caller's value is ignored for it. A guest's claim link keeps the validated caller value.
  if p_claim_member_id is not null and (p_expires_in_hours is null or p_expires_in_hours not between 1 and 720) then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;

  if p_claim_member_id is not null then
    select * into v_target from public.trip_members m
     where m.id = p_claim_member_id and m.trip_id = p_trip_id and m.status = 'active';
    if not found then
      raise exception 'member_not_found' using errcode = 'P0001';
    end if;
    if v_target.user_id is not null then
      raise exception 'not_a_guest' using errcode = 'P0001';
    end if;
    -- one live claim link per guest: the previous one stops working (friend links have no secret to remove)
    update public.trip_invites
       set revoked_at = now(), revoked_by = v_ctx.caller_member_id
     where claim_member_id = p_claim_member_id and revoked_at is null;
  else
    -- a valid general link already exists: refuse, so a stale screen cannot kill a link people already received
    if exists (
      select 1 from public.trip_invites i
       where i.trip_id = p_trip_id and i.claim_member_id is null and i.revoked_at is null and i.expires_at > now()
    ) then
      raise exception 'invite_exists' using errcode = 'P0001';
    end if;
    -- an expired link that was never revoked is cleared away (and its secret removed) so a new one can be made
    delete from vault.secrets where id in (
      select i.token_secret_id from public.trip_invites i
       where i.trip_id = p_trip_id and i.claim_member_id is null and i.revoked_at is null and i.token_secret_id is not null
    );
    update public.trip_invites
       set revoked_at = now(), revoked_by = v_ctx.caller_member_id, token_secret_id = null
     where trip_id = p_trip_id and claim_member_id is null and revoked_at is null;
  end if;

  -- 256 bits: three random UUIDs (366 bits of strong randomness) reduced by SHA-256, as lower-case hex.
  v_token := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex');
  v_expires := now() + make_interval(hours => case when p_claim_member_id is null then 168 else p_expires_in_hours end);

  insert into public.trip_invites (trip_id, token_hash, claim_member_id, created_by, expires_at)
  values (p_trip_id, public.invite_token_hash(v_token), p_claim_member_id, v_ctx.caller_member_id, v_expires)
  returning id into v_id;

  if p_claim_member_id is null then
    -- the general link only: keep its token encrypted so it can be copied again (the name carries no secret)
    v_secret := vault.create_secret(v_token, 'trip-invite-' || v_id::text, 'general invitation link of a trip');
    update public.trip_invites set token_secret_id = v_secret where id = v_id;
  end if;

  return query select v_id, v_token, v_expires;
end;
$$;

revoke all on function public.create_invite(uuid, uuid, int) from public, anon;
grant execute on function public.create_invite(uuid, uuid, int) to authenticated;

notify pgrst, 'reload schema';
