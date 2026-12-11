-- Migration #25 (M9.4): group polls (LOCAL ONLY until approved; forward-only). Requires 20261210200000 (plan_context).
--
--   * trip_polls (question, status open|closed), trip_poll_options (2..10, IMMUTABLE after creation: enforced by triggers),
--     trip_poll_votes (PRIMARY KEY (poll_id, user_id): one vote per person; composite FK so the option belongs to the same poll).
--   * Read = any ACTIVE member. Create = any active member (registered by construction: it needs a login). Vote = active registered
--     member, only while the poll is OPEN and the trip is not archived. Close = poll creator or trip admin; reopening is not supported.
--   * cast_vote uses only auth.uid(): nobody (admin included) can vote for someone else. It locks the poll row FOR SHARE so
--     it serialises against close_poll (FOR UPDATE); concurrent calls by one user end as ONE row (upsert on the primary key).
--   * Former members: their recorded votes STAY and still count (results never change retroactively); they cannot read or vote.
--   * Vote rows are not readable by clients directly (no select grant): use get_poll_results / list_trip_polls, which expose counts
--     and the caller's OWN vote only (nobody sees who voted for what).
-- Errors: not_authenticated (28000), trip_not_found, trip_archived, poll_not_found, option_not_found, poll_closed, not_allowed,
--   invalid_options, limit_reached (100 polls per trip), invalid_request; bad text raises check_violation (23514).

create table public.trip_polls (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.trips (id) on delete cascade,
  question   text not null constraint trip_polls_question_length check (char_length(question) between 1 and 200 and question = btrim(question)),
  status     text not null default 'open' constraint trip_polls_status_values check (status in ('open', 'closed')),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  closed_at  timestamptz,
  closed_by  uuid references public.profiles (id),
  constraint trip_polls_closed_consistent check ((status = 'closed') = (closed_at is not null) and (closed_at is null) = (closed_by is null)),
  constraint trip_polls_id_trip_unique unique (id, trip_id)
);
create index trip_polls_trip_idx on public.trip_polls (trip_id, status, created_at desc);

create table public.trip_poll_options (
  id       uuid primary key default gen_random_uuid(),
  poll_id  uuid not null references public.trip_polls (id) on delete cascade,
  label    text not null constraint trip_poll_options_label_length check (char_length(label) between 1 and 100 and label = btrim(label)),
  position int not null constraint trip_poll_options_position_range check (position between 0 and 9),
  constraint trip_poll_options_poll_position_unique unique (poll_id, position),
  constraint trip_poll_options_poll_id_unique unique (poll_id, id)
);

create table public.trip_poll_votes (
  poll_id    uuid not null references public.trip_polls (id) on delete cascade,
  user_id    uuid not null references public.profiles (id),
  option_id  uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (poll_id, user_id),
  constraint trip_poll_votes_option_same_poll foreign key (poll_id, option_id) references public.trip_poll_options (poll_id, id)
);
create index trip_poll_votes_option_idx on public.trip_poll_votes (poll_id, option_id);
create trigger trip_poll_votes_set_updated_at before update on public.trip_poll_votes
  for each row execute function public.set_updated_at();

-- Options are immutable: no update ever; insert only inside the transaction that created the poll; delete only by cascade.
create function public.trip_poll_options_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.trip_polls p where p.id = new.poll_id and p.created_at = now()) then
      raise exception 'poll_options_immutable' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if exists (select 1 from public.trip_polls p where p.id = old.poll_id) then
      raise exception 'poll_options_immutable' using errcode = 'P0001';
    end if;
    return old;
  end if;
  raise exception 'poll_options_immutable' using errcode = 'P0001';
end;
$$;
revoke all on function public.trip_poll_options_immutable() from public, anon, authenticated;
create trigger trip_poll_options_immutable_ins before insert on public.trip_poll_options for each row execute function public.trip_poll_options_immutable();
create trigger trip_poll_options_immutable_upd before update on public.trip_poll_options for each row execute function public.trip_poll_options_immutable();
create trigger trip_poll_options_immutable_del before delete on public.trip_poll_options for each row execute function public.trip_poll_options_immutable();

alter table public.trip_polls enable row level security;
alter table public.trip_poll_options enable row level security;
alter table public.trip_poll_votes enable row level security;
create policy trip_polls_select_members on public.trip_polls for select to authenticated using (public.is_trip_member(trip_id));
create policy trip_poll_options_select_members on public.trip_poll_options for select to authenticated
  using (exists (select 1 from public.trip_polls p where p.id = poll_id and public.is_trip_member(p.trip_id)));
-- votes: RLS on, no policy and no grant = no direct reads (results come from the functions).
revoke all on public.trip_polls, public.trip_poll_options, public.trip_poll_votes from public, anon, authenticated;
grant select on public.trip_polls, public.trip_poll_options to authenticated;

create function public.create_poll(p_trip_id uuid, p_question text, p_options text[])
returns public.trip_polls
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_row public.trip_polls;
  v_labels text[];
begin
  if p_options is null or cardinality(p_options) not between 2 and 10 then
    raise exception 'invalid_options' using errcode = 'P0001';
  end if;
  select array_agg(btrim(o) order by ord) into v_labels from unnest(p_options) with ordinality as t(o, ord);
  if exists (select 1 from unnest(v_labels) l where l is null or l = '')
     or (select count(distinct lower(l)) from unnest(v_labels) l) <> cardinality(v_labels) then
    raise exception 'invalid_options' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_poll:' || p_trip_id::text, 0));
  if (select count(*) from public.trip_polls p where p.trip_id = p_trip_id) >= 100 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.trip_polls (trip_id, question, created_by) values (p_trip_id, btrim(p_question), v_ctx.user_id)
  returning * into v_row;
  insert into public.trip_poll_options (poll_id, label, position)
  select v_row.id, l, (ord - 1)::int from unnest(v_labels) with ordinality as t(l, ord);
  return v_row;
end;
$$;

create function public.cast_vote(p_trip_id uuid, p_poll_id uuid, p_option_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_status text;
begin
  select p.status into v_status from public.trip_polls p where p.id = p_poll_id and p.trip_id = p_trip_id for share;
  if not found then
    raise exception 'poll_not_found' using errcode = 'P0001';
  end if;
  if v_status <> 'open' then
    raise exception 'poll_closed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.trip_poll_options o where o.id = p_option_id and o.poll_id = p_poll_id) then
    raise exception 'option_not_found' using errcode = 'P0001';
  end if;
  insert into public.trip_poll_votes (poll_id, user_id, option_id) values (p_poll_id, v_ctx.user_id, p_option_id)
  on conflict (poll_id, user_id) do update set option_id = excluded.option_id
    where public.trip_poll_votes.option_id is distinct from excluded.option_id;
  return public.plan_poll_result(p_poll_id, v_ctx.user_id);
end;
$$;

create function public.close_poll(p_trip_id uuid, p_poll_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, true);
  v_poll public.trip_polls;
begin
  select * into v_poll from public.trip_polls p where p.id = p_poll_id and p.trip_id = p_trip_id for update;
  if not found then
    raise exception 'poll_not_found' using errcode = 'P0001';
  end if;
  if v_poll.created_by <> v_ctx.user_id and v_ctx.role <> 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if v_poll.status = 'open' then
    update public.trip_polls set status = 'closed', closed_at = now(), closed_by = v_ctx.user_id where id = p_poll_id;
  end if;
  return public.plan_poll_result(p_poll_id, v_ctx.user_id);
end;
$$;

-- Result shape (jsonb): {poll_id, question, status, created_by, created_at, closed_at,
--   options:[{option_id,label,position,votes}], total_votes, my_option_id, eligible_voters, eligible_voted}
-- total_votes counts ALL recorded votes (former members included). eligible_voters = ACTIVE registered members now;
-- eligible_voted = how many of those have voted.
create function public.plan_poll_result(p_poll_id uuid, p_uid uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'poll_id', p.id, 'question', p.question, 'status', p.status, 'created_by', p.created_by,
    'created_at', p.created_at, 'closed_at', p.closed_at,
    'options', (select coalesce(jsonb_agg(jsonb_build_object('option_id', o.id, 'label', o.label, 'position', o.position,
                  'votes', (select count(*) from public.trip_poll_votes v where v.option_id = o.id)) order by o.position), '[]'::jsonb)
                  from public.trip_poll_options o where o.poll_id = p.id),
    'total_votes', (select count(*) from public.trip_poll_votes v where v.poll_id = p.id),
    'my_option_id', (select v.option_id from public.trip_poll_votes v where v.poll_id = p.id and v.user_id = p_uid),
    'eligible_voters', (select count(*) from public.trip_members m where m.trip_id = p.trip_id and m.status = 'active' and m.user_id is not null),
    'eligible_voted', (select count(*) from public.trip_poll_votes v join public.trip_members m
                         on m.trip_id = p.trip_id and m.user_id = v.user_id and m.status = 'active'
                        where v.poll_id = p.id))
    from public.trip_polls p where p.id = p_poll_id;
$$;
revoke all on function public.plan_poll_result(uuid, uuid) from public, anon, authenticated;

create function public.get_poll_results(p_trip_id uuid, p_poll_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, false);
  v_res jsonb;
begin
  if not exists (select 1 from public.trip_polls p where p.id = p_poll_id and p.trip_id = p_trip_id) then
    raise exception 'poll_not_found' using errcode = 'P0001';
  end if;
  v_res := public.plan_poll_result(p_poll_id, v_ctx.user_id);
  return v_res;
end;
$$;

-- All polls of the trip (newest first), each in the result shape above.
create function public.list_trip_polls(p_trip_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, false);
begin
  return (select coalesce(jsonb_agg(public.plan_poll_result(p.id, v_ctx.user_id) order by p.created_at desc, p.id), '[]'::jsonb)
            from public.trip_polls p where p.trip_id = p_trip_id);
end;
$$;

revoke all on function public.create_poll(uuid, text, text[]) from public, anon;
revoke all on function public.cast_vote(uuid, uuid, uuid) from public, anon;
revoke all on function public.close_poll(uuid, uuid) from public, anon;
revoke all on function public.get_poll_results(uuid, uuid) from public, anon;
revoke all on function public.list_trip_polls(uuid) from public, anon;
grant execute on function public.create_poll(uuid, text, text[]) to authenticated;
grant execute on function public.cast_vote(uuid, uuid, uuid) to authenticated;
grant execute on function public.close_poll(uuid, uuid) to authenticated;
grant execute on function public.get_poll_results(uuid, uuid) to authenticated;
grant execute on function public.list_trip_polls(uuid) to authenticated;
