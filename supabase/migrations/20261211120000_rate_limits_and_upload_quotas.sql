-- Migration #29: server-side rate limits and photo-upload quotas (forward-only; does not touch migrations 1-28; apply only after approval and only after #27).
--
-- WHY: the app talks to Supabase directly (PostgREST functions and Storage), not through the Hono API, so no API middleware sees these calls. Supabase Auth
-- already rate-limits sign-in, sign-up, password recovery and email sending on its own side; nothing limited how fast ONE signed-in account could create
-- trips, invitations, join requests, expenses, repayments, polls or plan items, or how many photos it could upload. This migration adds that, in the database,
-- where it cannot be bypassed by a modified app.
--
-- HOW:
--   * public.rate_limit_counters: one counter row per (account, operation, fixed time window). No grants at all: only the functions below touch it.
--   * public.rate_limit_hit(op, limit, window_seconds): counts one use for auth.uid() and raises SQLSTATE PT429 ("rate_limited", hint "retry_after=<seconds>")
--     when the limit for the window is passed. PostgREST turns PT429 into HTTP 429. rate_limit_take() is the same but returns false (for Storage policies).
--   * public.rate_limit_trigger(): a BEFORE INSERT trigger function. It is attached to the tables where new rows are created, so EVERY path that creates
--     a row is counted, however it is called, with no change to any existing function. The count happens in the same transaction as the insert: a request
--     that fails validation is rolled back with its count (a failed attempt never uses up a person's allowance), and an idempotent retry of an expense or
--     repayment inserts nothing, so it is never counted and never recorded twice.
--   * Storage: a RESTRICTIVE insert policy (it is AND-ed with every existing policy, so it can only narrow access) limits uploads to 20 an hour per account,
--     at most 8 files in a person's avatar folder and 24 cover files across the trips they administer; the per-trip limit of 4 stays in migration #27.
--     Uploads are serialised per account (advisory lock) so two simultaneous uploads cannot both pass the count.
--
-- WHAT THIS DOES NOT DO (see docs/RATE_LIMITING_AND_ABUSE.md): it does not limit signed-out calls (preview_invite has no account to count; its tokens are 256 bits,
-- so guessing is infeasible, and edge limiting is documented as a launch task), it does not replace Supabase Auth's own limits, and a fixed window allows up to
-- twice the limit around a window boundary. No existing table, grant, policy or function is changed.

do $$
begin
  if to_regprocedure('public.trip_cover_can_upload(uuid)') is null then
    raise exception 'Migration #27 (trip covers) must be applied before migration #29.';
  end if;
  if to_regclass('storage.objects') is null then
    raise exception 'Supabase Storage is not available in this database; migration #29 needs it.';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_upload_limits') then
    raise exception 'Migration #29 has already been applied (policy storage_upload_limits exists).';
  end if;
end
$$;

-- 1. The counters (no grants, row-level security on with no policy: unreachable from the API)
create table if not exists public.rate_limit_counters (
  user_id      uuid        not null,
  op           text        not null check (char_length(op) between 1 and 64),
  window_start timestamptz not null,
  hits         integer     not null check (hits >= 0),
  primary key (user_id, op, window_start)
);
alter table public.rate_limit_counters enable row level security;
revoke all on table public.rate_limit_counters from public, anon, authenticated;

-- 2. Counting. take: false when over the limit. hit: raises PT429 when over the limit.
create or replace function public.rate_limit_take(p_op text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_ws   timestamptz;
  v_hits integer;
begin
  if v_uid is null then
    return true; -- nobody to count (signed-out or internal calls); every writable path here requires a signed-in account anyway
  end if;
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'invalid_rate_limit' using errcode = 'P0001';
  end if;
  v_ws := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limit_counters as c (user_id, op, window_start, hits)
  values (v_uid, p_op, v_ws, 1)
  on conflict (user_id, op, window_start) do update set hits = c.hits + 1
  returning c.hits into v_hits;
  if v_hits = 1 then
    -- first use in a new window: drop this account's counters older than two days (keeps the table tiny, touches only this account's rows)
    delete from public.rate_limit_counters d where d.user_id = v_uid and d.window_start < now() - interval '2 days';
  end if;
  return v_hits <= p_limit;
end;
$$;

create or replace function public.rate_limit_hit(p_op text, p_limit integer, p_window_seconds integer)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is not null and not public.rate_limit_take(p_op, p_limit, p_window_seconds) then
    raise exception 'rate_limited' using errcode = 'PT429', hint = 'retry_after=' || greatest(1, least(p_window_seconds, 3600))::text;
  end if;
end;
$$;

create or replace function public.rate_limit_trigger()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.rate_limit_hit(tg_argv[0], tg_argv[1]::integer, tg_argv[2]::integer);
  return new;
end;
$$;

revoke all on function public.rate_limit_take(text, integer, integer) from public, anon, authenticated;
revoke all on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.rate_limit_trigger() from public, anon, authenticated;

-- 3. Where new rows are created. Limits are per account: an hourly one (bursts) and, for the things people create most, a daily one.
--    A real person stays far below these (a trip, a few dozen expenses, a handful of invitations); a script does not.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('trips',                  'create_trip',      15,  3600),
      ('trips',                  'create_trip_day',  60,  86400),
      ('trip_members',           'member_add',       120, 3600),
      ('trip_invites',           'invite_create',    30,  3600),
      ('trip_join_requests',     'join_request',     20,  3600),
      ('trip_join_requests',     'join_request_day', 60,  86400),
      ('expenses',               'expense_create',   200, 3600),
      ('expenses',               'expense_day',      1000, 86400),
      ('repayments',             'repayment_create', 60,  3600),
      ('repayments',             'repayment_day',    300, 86400),
      ('trip_polls',             'poll_create',      30,  3600),
      ('trip_poll_votes',        'poll_vote',        400, 3600),
      ('trip_activities',        'plan_item',        400, 3600),
      ('trip_tasks',             'plan_item',        400, 3600),
      ('shared_packing_items',   'plan_item',        400, 3600),
      ('personal_packing_items', 'plan_item',        400, 3600)
    ) as t(tbl, op, lim, win)
  loop
    execute format('drop trigger if exists %I on public.%I', 'rl_' || r.op || '_' || r.tbl, r.tbl);
    execute format('create trigger %I before insert on public.%I for each row execute function public.rate_limit_trigger(%L, %L, %L)',
                   'rl_' || r.op || '_' || r.tbl, r.tbl, r.op, r.lim::text, r.win::text);
  end loop;
end
$$;

-- 4. Photo uploads (both private buckets). Returns false (Storage answers "new row violates row-level security policy") instead of raising.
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
  return v_n < 24;
end;
$$;

revoke all on function public.upload_within_limits(text, text) from public, anon;
grant execute on function public.upload_within_limits(text, text) to authenticated;

drop policy if exists storage_upload_limits on storage.objects;
create policy storage_upload_limits on storage.objects
  as restrictive
  for insert to authenticated
  with check (public.upload_within_limits(bucket_id, name));
