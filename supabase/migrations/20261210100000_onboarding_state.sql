-- Migration #21: account-level onboarding state (LOCAL ONLY until approved; forward-only; does not touch migrations 1-20).
--
--   * profiles.onboarding_completed_at: when the person finished OR skipped the short introduction, or NULL = not yet shown.
--     It follows the account to every device and reinstall. It is a convenience flag only: it is never an authorization boundary
--     (nothing in the database or the API reads it to allow or refuse anything).
--   * BACKFILL: every profile that exists when this runs is stamped now() (grandfathered: existing people never see the introduction).
--     Profiles created afterwards start with NULL (the sign-up trigger inserts only id and display_name).
--   * complete_onboarding(): the ONLY way to set it. SECURITY DEFINER, always for auth.uid() itself, idempotent (sets it only while NULL, so the
--     first completion time is kept), returns the stored time. Granted to authenticated only.
--   * The column is NOT in profiles' column-level UPDATE grant (see 20261118000000_profiles.sql), so a client cannot write it through the table;
--     this migration deliberately does not widen that grant, and the tests assert it.

alter table public.profiles add column if not exists onboarding_completed_at timestamptz;

comment on column public.profiles.onboarding_completed_at is 'When the person finished or skipped onboarding, or NULL if it has not been shown yet. Set only by complete_onboarding(). Not used for authorization.';

-- Existing accounts are grandfathered. (Runs once, as part of this migration, before any new profile can exist with NULL.)
update public.profiles set onboarding_completed_at = now() where onboarding_completed_at is null;

create or replace function public.complete_onboarding()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_at  timestamptz;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  update public.profiles p
     set onboarding_completed_at = coalesce(p.onboarding_completed_at, now())
   where p.id = v_uid
     and p.deleted_at is null
     and p.onboarding_completed_at is null;

  select p.onboarding_completed_at into v_at
    from public.profiles p
   where p.id = v_uid and p.deleted_at is null;
  if not found then
    raise exception 'profile_missing' using errcode = 'P0001';
  end if;
  return v_at;
end;
$$;

revoke all on function public.complete_onboarding() from public, anon;
grant execute on function public.complete_onboarding() to authenticated;

notify pgrst, 'reload schema';
