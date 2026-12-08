-- TripMate migration 20261202100000 (#18): versioned acceptance of the Terms and the Privacy notice (forward-only, after the reviewed M8 files #14-#17).
--
-- WHAT
--   * legal_documents: the CURRENT version of each document a person must accept (terms, privacy notice). Nothing else.
--   * legal_acceptances: one row per person per document version, with the time. No IP address, no device data (data minimisation).
--     Nobody is given an acceptance they did not make: existing accounts start with NO rows and must accept.
--   * accept_legal(...) / legal_status(): the only way to write or read these, always for auth.uid() itself, for every sign-in method
--     (email, Google, a link), because the check is on the account, not on any sign-in screen.
--   * ENFORCEMENT on the server, not only a disabled button: triggers on the tables that CREATE things (trips, expenses, repayments, invites,
--     join requests, members) refuse the caller unless they have accepted the CURRENT versions, and the same on EDITS of trips and expenses
--     (so an edit cannot be used to get round it). Never blocked, whatever the state of acceptance: reading, exporting, deleting an expense,
--     archiving a trip, leaving a trip, editing the caller's own profile, signing out, and legal_status() / accept_legal() themselves.
--   * The switch is legal_config.enforce, OFF in this migration, so applying it changes nothing for anyone until it is switched on
--     deliberately (after approved legal text, real versions, and a verified acceptance flow). Switch it only as the project owner in the SQL
--     editor; no API role can change it.
-- The seeded versions are DRAFT placeholders, not finished legal documents. Before any real release a later migration adds the approved versions
-- (new rows, is_current moved); everyone is then asked again, because acceptance is per version.
-- Removed from the earlier draft of this file (never applied anywhere): the adult confirmation and the optional marketing/analytics consent
-- tables and functions. Those features are deferred.
-- STATUS: written and tested locally; NOT applied to the live project until approved.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public.legal_documents (
  kind         text        not null check (kind in ('terms', 'privacy')),
  version      text        not null check (char_length(version) between 1 and 40),
  published_at timestamptz not null default now(),
  is_current   boolean     not null default false,
  primary key (kind, version)
);
create unique index if not exists legal_documents_one_current on public.legal_documents (kind) where is_current;

alter table public.legal_documents enable row level security;
revoke all on public.legal_documents from public, anon, authenticated;
grant select on public.legal_documents to anon, authenticated;
create policy legal_documents_select on public.legal_documents for select to anon, authenticated using (true);

insert into public.legal_documents (kind, version, is_current) values
  ('terms', '0.1-draft', true),
  ('privacy', '0.1-draft', true)
on conflict do nothing;

create table if not exists public.legal_acceptances (
  user_id     uuid        not null references auth.users (id) on delete cascade,
  kind        text        not null,
  version     text        not null,
  accepted_at timestamptz not null default now(),
  source      text        not null check (source in ('signup', 'gate')),
  primary key (user_id, kind, version),
  foreign key (kind, version) references public.legal_documents (kind, version)
);
alter table public.legal_acceptances enable row level security;
revoke all on public.legal_acceptances from public, anon, authenticated;
grant select on public.legal_acceptances to authenticated;
create policy legal_acceptances_select_own on public.legal_acceptances for select to authenticated using (user_id = auth.uid());

create table if not exists public.legal_config (
  key   text    primary key,
  value boolean not null
);
alter table public.legal_config enable row level security;
revoke all on public.legal_config from public, anon, authenticated; -- no policy, no grant: only the project owner can read or change it
insert into public.legal_config (key, value) values ('enforce', false) on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Reading and writing, always for the caller itself
-- ---------------------------------------------------------------------------
create or replace function public.legal_accepted(p_user uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$
  select not exists (
    select 1 from public.legal_documents d
     where d.is_current
       and not exists (select 1 from public.legal_acceptances a where a.user_id = p_user and a.kind = d.kind and a.version = d.version)
  );
$$;
revoke all on function public.legal_accepted(uuid) from public, anon, authenticated;

create or replace function public.legal_status()
returns table (kind text, current_version text, accepted boolean)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  return query
    select d.kind, d.version,
           exists (select 1 from public.legal_acceptances a where a.user_id = auth.uid() and a.kind = d.kind and a.version = d.version)
      from public.legal_documents d
     where d.is_current
     order by d.kind;
end;
$$;
revoke all on function public.legal_status() from public, anon;
grant execute on function public.legal_status() to authenticated;

create or replace function public.accept_legal(p_terms_version text, p_privacy_version text, p_source text default 'gate')
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_source not in ('signup', 'gate') then
    raise exception 'invalid_source' using errcode = '22023';
  end if;
  -- the caller must have accepted what is CURRENT: a stale screen cannot record acceptance of an old version
  if not exists (select 1 from public.legal_documents where kind = 'terms' and version = p_terms_version and is_current)
     or not exists (select 1 from public.legal_documents where kind = 'privacy' and version = p_privacy_version and is_current) then
    raise exception 'stale_legal_version' using errcode = '22023';
  end if;
  insert into public.legal_acceptances (user_id, kind, version, source)
  select v_uid, d.kind, d.version, p_source
    from public.legal_documents d
   where d.is_current
  on conflict do nothing;
end;
$$;
revoke all on function public.accept_legal(text, text, text) from public, anon;
grant execute on function public.accept_legal(text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Server-side enforcement where things are CREATED, and where trips and expenses are EDITED
-- ---------------------------------------------------------------------------
create or replace function public.legal_enforcement_check()
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  -- no signed-in caller (migrations, the project owner's own SQL, test fixtures): not an API request, nothing to enforce
  if auth.uid() is null then
    return;
  end if;
  if coalesce((select c.value from public.legal_config c where c.key = 'enforce'), false)
     and not public.legal_accepted(auth.uid()) then
    raise exception 'legal_acceptance_required' using errcode = '42501', hint = 'Accept the current terms and privacy notice to continue.';
  end if;
end;
$$;
revoke all on function public.legal_enforcement_check() from public, anon, authenticated;

create or replace function public.require_legal_acceptance()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public.legal_enforcement_check();
  return new;
end;
$$;
revoke all on function public.require_legal_acceptance() from public, anon, authenticated;

-- Edits. Deleting an expense and archiving a trip stay open to everyone (they remove or freeze data, they do not create it).
create or replace function public.require_legal_acceptance_on_edit()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'expenses' then
    if old.deleted_at is null and new.deleted_at is not null then
      return new;
    end if;
  elsif tg_table_name = 'trips' then
    if old.status is distinct from 'archived' and new.status = 'archived' then
      return new;
    end if;
  end if;
  perform public.legal_enforcement_check();
  return new;
end;
$$;
revoke all on function public.require_legal_acceptance_on_edit() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['trips', 'expenses', 'repayments', 'trip_invites', 'trip_join_requests', 'trip_members'] loop
    execute format('drop trigger if exists require_legal_acceptance on public.%I', t);
    execute format('create trigger require_legal_acceptance before insert on public.%I for each row execute function public.require_legal_acceptance()', t);
  end loop;
  foreach t in array array['trips', 'expenses'] loop
    execute format('drop trigger if exists require_legal_acceptance_edit on public.%I', t);
    execute format('create trigger require_legal_acceptance_edit before update on public.%I for each row execute function public.require_legal_acceptance_on_edit()', t);
  end loop;
end $$;
