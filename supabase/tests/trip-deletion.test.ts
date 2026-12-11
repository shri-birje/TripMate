import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TestUsers, newDatabase } from './harness';

/**
 * Migration #30: permanent trip deletion (docs/TRIP_DELETION_DESIGN.md). Real migrations, real engine (PGlite, one connection: see the
 * concurrency notes at the end of this file for what can and cannot be proved here).
 */
const NAMED = [
  'repayment_reversals_requested_by_fk', 'repayment_reversals_requested_for_fk', 'repayment_reversals_proposer_fk', 'repayment_reversals_decider_fk',
  'repayment_events_actor_fk', 'repayment_events_represented_fk',
];

async function world(opts: { rateLimits?: boolean } = {}) {
  const db = await newDatabase(opts);
  const users = new TestUsers(db);
  const asha = await users.signUp('asha@example.com', 'Asha');
  const ravi = await users.signUp('ravi@example.com', 'Ravi');
  const sam = await users.signUp('sam@example.com', 'Sam');
  const as = async <T = any>(who: string | null, sql: string, args: unknown[] = []) => {
    if (who === null) await users.asAdmin(); else await users.asUser(who);
    try { return (await db.query<T>(sql, args)).rows; } finally { await users.asAdmin(); }
  };
  const err = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error & { detail?: string }) => `${e.message}${e.detail ? ` [${e.detail}]` : ''}`);
  const trip = async (who: string, name = 'Trip') => (await as<{ id: string }>(who, `select id from public.create_trip($1, 'Goa', '2026-12-27', '2026-12-30')`, [name]))[0]!.id;
  const me = async (t: string, who: string) => (await as<{ id: string }>(null, `select id from public.trip_members where trip_id=$1 and user_id=$2`, [t, who]))[0]!.id;
  const guest = async (who: string, t: string, name: string) => (await as<{ member_id: string }>(who, `select * from public.add_guest_member($1, $2)`, [t, name]))[0]!.member_id;
  const expense = (who: string, t: string, payer: string, people: string[], amount: number, inputs: string | null = null) =>
    as(who, 'select * from public.create_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7, $8, $9::uuid[], $10::jsonb, $11::jsonb)',
      [t, randomUUID(), 'Dinner', amount, '2026-12-28', 'food', null, 'equal', people, JSON.stringify([{ member_id: payer, paid_minor: amount }]), inputs]);
  const eligibility = async (who: string, t: string) => (await as<any>(who, `select * from public.get_trip_deletion_eligibility($1)`, [t]))[0];
  const del = (who: string, t: string, name: string | null = null) => as<any>(who, `select * from public.delete_trip($1, $2)`, [t, name]);
  const tables = async () => (await as<{ t: string }>(null, `select table_name t from information_schema.columns where table_schema='public' and column_name='trip_id' order by 1`)).map((r) => r.t);
  const snapshot = async (t: string) => {
    const out: Record<string, number> = {};
    for (const tb of await tables()) out[tb] = (await as<{ n: number }>(null, `select count(*)::int n from public.${tb} where trip_id=$1`, [t]))[0]!.n;
    out.trips = (await as<{ n: number }>(null, `select count(*)::int n from public.trips where id=$1`, [t]))[0]!.n;
    out.storage = (await as<{ n: number }>(null, `select count(*)::int n from storage.objects where name like $1`, [`${t}/%`]))[0]!.n;
    return out;
  };
  const gone = async (t: string) => Object.values(await snapshot(t)).every((n) => n === 0);
  return { db, users, as, err, asha, ravi, sam, trip, me, guest, expense, eligibility, del, snapshot, gone };
}

describe('migration #30: who may delete, and when', () => {
  it('an empty trip: eligible with no data, deleted with a simple confirmation, and a repeat is "trip_not_found"', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Oops');
    const e = await w.eligibility(w.asha, t);
    expect(e).toMatchObject({ eligible: true, blockers: [], has_data: false });
    expect(await w.del(w.asha, t)).toEqual([{ deleted: true, cleanup_paths: [] }]);
    expect(await w.gone(t)).toBe(true);
    expect(await w.err(w.del(w.asha, t))).toMatch(/trip_not_found/);
  });

  it('a solo trip with shared and personal expenses and budgets needs the exact name, and removes everything (history included)', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Solo Goa');
    const other = await w.trip(w.asha, 'Keep me');
    const samTrip = await w.trip(w.sam, 'Sam trip');
    const a = await w.me(t, w.asha);
    await w.expense(w.asha, t, a, [a], 120000);
    await w.as(w.asha, 'select * from public.create_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7, $8, $9::uuid[], $10::jsonb, $11::jsonb, $12)',
      [t, randomUUID(), 'Snacks', 5000, '2026-12-28', 'food', null, 'equal', [a], JSON.stringify([{ member_id: a, paid_minor: 5000 }]), null, 'personal']).catch(() => undefined);
    await w.as(null, `update public.trips set budget_minor = 500000 where id=$1`, [t]);
    const aOther = await w.me(other, w.asha);
    await w.expense(w.asha, other, aOther, [aOther], 7000);
    const keep = await w.snapshot(other);
    const keepSam = await w.snapshot(samTrip);
    const e = await w.eligibility(w.asha, t);
    expect(e.eligible).toBe(true);
    expect(e.has_data).toBe(true);
    expect(e.expense_count).toBeGreaterThanOrEqual(1);
    expect(e.budget_set).toBe(true);
    expect(await w.err(w.del(w.asha, t))).toMatch(/confirm_name_mismatch/);
    expect(await w.err(w.del(w.asha, t, 'solo goa'))).toMatch(/confirm_name_mismatch/);
    expect(await w.err(w.del(w.asha, t, 'Solo Goa '))).toMatch(/confirm_name_mismatch/);
    const before = await w.snapshot(t);
    expect(before.expense_revisions).toBeGreaterThan(0);
    expect((await w.del(w.asha, t, 'Solo Goa'))[0].deleted).toBe(true);
    expect(await w.gone(t)).toBe(true);
    expect(await w.snapshot(other)).toEqual(keep);
    expect(await w.snapshot(samTrip)).toEqual(keepSam);
  });

  it('guests: an unsettled balance blocks; once settled by a completed repayment the trip (and the repayment history) can be deleted', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'With Gita');
    const a = await w.me(t, w.asha);
    const g = await w.guest(w.asha, t, 'Gita');
    await w.expense(w.asha, t, a, [a, g], 100000); // Gita owes Asha 500.00
    let e = await w.eligibility(w.asha, t);
    expect(e.blockers).toEqual(['unsettled_balances']);
    expect(e.guest_count).toBe(1);
    expect(await w.err(w.del(w.asha, t, 'With Gita'))).toMatch(/not_deletable \[unsettled_balances\]/);
    // the owner records Gita's repayment (owner-managed trip: confirmed at once)
    await w.as(w.asha, 'select * from public.create_attested_repayment($1, $2, $3, $4, 50000, $5, null)', [t, randomUUID(), g, a, 'cash']);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.repayments where trip_id=$1 and status='confirmed'`, [t]))[0]!.n).toBe(1);
    e = await w.eligibility(w.asha, t);
    expect(e).toMatchObject({ eligible: true, blockers: [] });
    const before = await w.snapshot(t);
    expect(before.repayments).toBe(1);
    expect(before.repayment_events).toBeGreaterThan(0);
    expect(before.trip_member_events).toBeGreaterThan(0);
    await w.del(w.asha, t, 'With Gita');
    expect(await w.gone(t)).toBe(true);
  });

  it('an archived trip must be restored first', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Old');
    await w.as(null, `update public.trips set status='archived' where id=$1`, [t]);
    expect((await w.eligibility(w.asha, t)).blockers).toEqual(['trip_archived']);
    expect(await w.err(w.del(w.asha, t, 'Old'))).toMatch(/not_deletable \[trip_archived\]/);
    await w.as(null, `update public.trips set status='active' where id=$1`, [t]);
    expect((await w.del(w.asha, t))[0].deleted).toBe(true);
  });

  it('historically collaborative trips never become eligible: not after the other person left, nor for an admin who did not create it', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Shared');
    const r = (await w.as<{ id: string }>(null, `insert into public.trip_members (trip_id, user_id, display_name, role, status) values ($1,$2,'Ravi','member','active') returning id`, [t, w.ravi]))[0]!.id;
    expect((await w.eligibility(w.asha, t)).blockers).toContain('collaborative_history');
    await w.as(null, `update public.trip_members set status='left', left_at=now() where id=$1`, [r]);
    expect((await w.eligibility(w.asha, t)).blockers).toContain('collaborative_history');
    expect(await w.err(w.del(w.asha, t, 'Shared'))).toMatch(/collaborative_history/);
    // Ravi comes back as an administrator: still not the owner
    await w.as(null, `update public.trip_members set status='active', left_at=null, role='admin' where id=$1`, [r]);
    expect(await w.err(w.del(w.ravi, t, 'Shared'))).toMatch(/not_owner/);
    expect((await w.eligibility(w.ravi, t)).blockers).toContain('not_owner');
    expect(await w.snapshot(t)).toMatchObject({ trips: 1 });
  });

  it('members, strangers and signed-out callers cannot delete or even learn about the trip', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Mine');
    await w.as(null, `insert into public.trip_members (trip_id, user_id, display_name, role, status) values ($1,$2,'Ravi','member','active')`, [t, w.ravi]);
    expect(await w.err(w.del(w.ravi, t, 'Mine'))).toMatch(/not_owner/);
    expect(await w.err(w.del(w.sam, t, 'Mine'))).toMatch(/trip_not_found/);
    expect(await w.err(w.eligibility(w.sam, t))).toMatch(/trip_not_found/);
    expect(await w.err(w.del(w.sam, randomUUID(), 'x'))).toMatch(/trip_not_found/);
    await w.users.asAnon();
    await expect(w.db.query(`select * from public.delete_trip($1, null)`, [t])).rejects.toThrow(/permission denied/);
    await expect(w.db.query(`select * from public.get_trip_deletion_eligibility($1)`, [t])).rejects.toThrow(/permission denied/);
    await w.users.asUser(w.asha);
    await expect(w.db.query(`delete from public.trips where id=$1`, [t])).rejects.toThrow(/permission denied/);
    await expect(w.db.query(`select * from public.trip_deletion_state($1, $2)`, [t, w.asha])).rejects.toThrow(/permission denied/);
    await expect(w.db.query(`select * from public.trip_cover_cleanups`)).rejects.toThrow(/permission denied/);
    await w.users.asAdmin();
    expect(await w.snapshot(t)).toMatchObject({ trips: 1 });
  });

  it('pending repayments, pending reversals and pending join requests block (each reported), and a rejected request does not', async () => {
    const w = await world();
    // a shared trip with a pending repayment and a pending reversal: every blocker is listed, not just the first
    const t = await w.trip(w.asha, 'Busy');
    const a = await w.me(t, w.asha);
    const r = (await w.as<{ id: string }>(null, `insert into public.trip_members (trip_id, user_id, display_name, role, status) values ($1,$2,'Ravi','member','active') returning id`, [t, w.ravi]))[0]!.id;
    await w.expense(w.asha, t, a, [a, r], 200000);
    const done = randomUUID();
    await w.as(w.ravi, 'select * from public.create_repayment($1, $2, $3, $4, 50000, $5, null)', [t, done, r, a, 'cash']);
    await w.as(w.asha, 'select * from public.confirm_repayment($1, $2, 1)', [t, done]);
    await w.as(w.ravi, 'select * from public.create_repayment($1, $2, $3, $4, 10000, $5, null)', [t, randomUUID(), r, a, 'cash']);
    await w.as(w.asha, 'select * from public.request_reversal($1, $2, $3, $4, null)', [t, randomUUID(), done, 'not received']);
    const b = (await w.eligibility(w.asha, t)).blockers as string[];
    expect(b).toEqual(expect.arrayContaining(['collaborative_history', 'pending_repayments', 'pending_reversals', 'unsettled_balances']));

    // a never-shared trip with an invitation: a pending request blocks; after the owner rejects it the trip can go (invite, request and Vault secret too)
    const s = await w.trip(w.asha, 'Solo with link');
    const inv = (await w.as<any>(w.asha, 'select * from public.create_invite($1, null, 168)', [s]))[0];
    const req = (await w.as<any>(w.sam, 'select * from public.request_to_join($1)', [inv.token]))[0];
    expect((await w.eligibility(w.asha, s)).blockers).toEqual(['pending_join_requests']);
    await w.as(w.asha, 'select * from public.decide_join_request($1, $2, false)', [s, req.request_id]);
    const e = await w.eligibility(w.asha, s);
    expect(e).toMatchObject({ eligible: true, has_data: true });
    const secret = (await w.as<{ s: string }>(null, `select token_secret_id s from public.trip_invites where trip_id=$1`, [s]))[0]!.s;
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from vault.secrets where id=$1`, [secret]))[0]!.n).toBe(1);
    await w.del(w.asha, s, 'Solo with link');
    expect(await w.gone(s)).toBe(true);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from vault.secrets where id=$1`, [secret]))[0]!.n).toBe(0);
    // and Sam (whose request was rejected) is untouched and was never a member
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.profiles where id=$1`, [w.sam]))[0]!.n).toBe(1);
  });

  it('planning data (itinerary, tasks and packing assigned to a guest, personal packing, a poll with a vote) is counted and removed', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Planned');
    const g = await w.guest(w.asha, t, 'Gita');
    await w.as(w.asha, `select public.add_activity($1, 'Beach', '2026-12-28')`, [t]);
    await w.as(w.asha, `select public.add_task($1, 'Book taxi', null, $2, null)`, [t, g]);
    await w.as(w.asha, `select public.add_shared_packing_item($1, 'Tent', 1, null, $2)`, [t, g]);
    await w.as(w.asha, `select public.add_personal_packing_item($1, 'Hat')`, [t]);
    const poll = (await w.as<any>(w.asha, `select * from public.create_poll($1, 'Where?', array['North','South'])`, [t]))[0];
    const opt = (await w.as<{ id: string }>(null, `select id from public.trip_poll_options where poll_id=$1 order by 1 limit 1`, [poll.id]))[0]!.id;
    await w.as(w.asha, `select public.cast_vote($1, $2, $3)`, [t, poll.id, opt]);
    const e = await w.eligibility(w.asha, t);
    expect(e).toMatchObject({ eligible: true, has_data: true });
    expect(e.plan_item_count).toBe(5);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_poll_votes v join public.trip_polls p on p.id = v.poll_id where p.trip_id=$1`, [t]))[0]!.n).toBe(1);
    await w.del(w.asha, t, 'Planned');
    expect(await w.gone(t)).toBe(true);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_poll_options where poll_id=$1`, [poll.id]))[0]!.n).toBe(0);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_poll_votes where poll_id=$1`, [poll.id]))[0]!.n).toBe(0);
  });
});

describe('migration #30: foreign keys, rollback and existing protections', () => {
  /** A rich shared trip, populated through the real functions so that every kind of member reference exists. */
  const rich = async (w: Awaited<ReturnType<typeof world>>) => {
    const t = await w.trip(w.asha, 'Rich');
    const a = await w.me(t, w.asha);
    const inv = (await w.as<any>(w.asha, 'select * from public.create_invite($1, null, 168)', [t]))[0];
    const req = (await w.as<any>(w.ravi, 'select * from public.request_to_join($1)', [inv.token]))[0];
    await w.as(w.asha, 'select * from public.decide_join_request($1, $2, true)', [t, req.request_id]);
    const r = await w.me(t, w.ravi);
    const g = await w.guest(w.asha, t, 'Gita');
    const claim = (await w.as<any>(w.asha, 'select * from public.create_invite($1, $2, 24)', [t, g]))[0];
    await w.as(w.asha, 'select * from public.revoke_invite($1, $2)', [t, claim.invite_id]);
    const claim2 = (await w.as<any>(w.asha, 'select * from public.create_invite($1, $2, 24)', [t, g]))[0];
    await w.as(w.sam, 'select * from public.request_to_join($1)', [claim2.token]);
    await w.expense(w.asha, t, a, [a, r], 200000);
    const rep = randomUUID();
    await w.as(w.ravi, 'select * from public.create_repayment($1, $2, $3, $4, 50000, $5, null)', [t, rep, r, a, 'cash']);
    await w.as(w.asha, 'select * from public.confirm_repayment($1, $2, 1)', [t, rep]);
    await w.as(w.ravi, 'select * from public.request_reversal($1, $2, $3, $4, null)', [t, randomUUID(), rep, 'mistake']);
    await w.as(w.asha, `select public.add_task($1, 'Taxi', null, $2, null)`, [t, g]);
    await w.as(w.asha, `select public.add_shared_packing_item($1, 'Tent', 1, null, $2)`, [t, g]);
    const poll = (await w.as<any>(w.asha, `select * from public.create_poll($1, 'Q', array['A','B'])`, [t]))[0];
    const opt = (await w.as<{ id: string }>(null, `select id from public.trip_poll_options where poll_id=$1 limit 1`, [poll.id]))[0]!.id;
    await w.as(w.ravi, `select public.cast_vote($1, $2, $3)`, [t, poll.id, opt]);
    await w.as(null, `update public.trip_members set invited_by = $1 where id = $2`, [a, g]);
    return t;
  };
  const TEST_DELETE = `create function public.test_only_delete_deferring(p uuid, names text) returns void language plpgsql security definer set search_path = '' as $$
      begin if names <> '' then execute 'set constraints ' || names || ' deferred'; end if; delete from public.trips where id = p; end $$`;
  const list = (names: string[]) => names.map((x) => `public.${x}`).join(', ');

  it('exactly six foreign keys are DEFERRABLE INITIALLY IMMEDIATE; the already-deferred expense keys and every other key are unchanged', async () => {
    const w = await world();
    const rows = await w.as<{ n: string }>(null, `select conname n from pg_constraint where contype='f' and connamespace='public'::regnamespace and condeferrable and not condeferred order by 1`);
    expect(rows.map((r) => r.n).sort()).toEqual([...NAMED].sort());
    const already = await w.as<{ n: string }>(null, `select conname n from pg_constraint where contype='f' and connamespace='public'::regnamespace and condeferred order by 1`);
    expect(already.map((r) => r.n)).toEqual(['expense_payers_member_fk', 'expense_revisions_changer_fk', 'expense_splits_member_fk', 'expenses_creator_fk', 'expenses_deleter_fk', 'expenses_updater_fk', 'trip_member_budgets_member_fk']);
    for (const n of ['repayments_from_fk', 'trip_member_events_actor_member_id_fkey', 'trip_invites_created_by_fkey', 'trip_poll_votes_option_same_poll', 'trip_members_invited_by_fkey', 'expenses_category_id_fkey']) {
      expect((await w.as<{ d: boolean }>(null, `select condeferrable d from pg_constraint where conname=$1`, [n]))[0]!.d, n).toBe(false);
    }
  });

  it('ordinary operations keep immediate checking: removing a member still referenced by repayment history fails at that statement, not at commit', async () => {
    const w = await world();
    const t = await rich(w);
    const r = await w.me(t, w.ravi);
    await w.users.asAdmin();
    await w.db.exec('begin');
    const atStatement = await w.db.query(`delete from public.trip_members where id = $1`, [r]).then(() => 'statement ok', (e: Error) => e.message);
    await w.db.exec('rollback');
    expect(atStatement).toMatch(/^update or delete on table "trip_members" violates foreign key constraint/);
    // only when a transaction defers the named keys does the check move to commit (what delete_trip does, and then sets them back to immediate)
    await w.db.exec('begin');
    await w.db.exec(`set constraints ${list(NAMED)} deferred`);
    const deferredStmt = await w.db.query(`delete from public.repayments where false`).then(() => 'ok', (e: Error) => e.message);
    await w.db.exec('rollback');
    expect(deferredStmt).toBe('ok');
  });

  it('each of the six is necessary: deferring the other five, the real cascade fails on exactly that one', async () => {
    const w = await world();
    const t = await rich(w);
    await w.users.asAdmin();
    await w.db.exec(TEST_DELETE);
    const withData: string[] = [];
    for (const n of NAMED) {
      const col = (await w.as<{ c: string; t: string }>(null, `select conrelid::regclass::text t, (select attname from pg_attribute where attrelid=conrelid and attnum=conkey[1]) c from pg_constraint where conname=$1`, [n]))[0]!;
      if ((await w.as<{ k: number }>(null, `select count(*)::int k from public.${col.t} where trip_id=$1 and ${col.c} is not null`, [t]))[0]!.k > 0) withData.push(n);
    }
    // a reversal's proposer and decider exist only after a two-administrator override; same table, same cascade level as requested_by/for
    expect(NAMED.filter((n) => !withData.includes(n)).sort()).toEqual(['repayment_reversals_decider_fk', 'repayment_reversals_proposer_fk']);
    for (const n of withData) {
      await w.db.exec('begin');
      const msg = await w.db.query(`select public.test_only_delete_deferring($1, $2)`, [t, list(NAMED.filter((x) => x !== n))]).then(() => 'deleted', (e: Error) => e.message);
      await w.db.exec('rollback');
      expect(msg, `${n} not deferred`).toMatch(new RegExp(`violates foreign key constraint "${n}"`));
    }
    await w.db.exec('begin');
    expect(await w.db.query(`select public.test_only_delete_deferring($1, '')`, [t]).then(() => 'deleted', (e: Error) => e.message)).toMatch(/violates foreign key constraint "repayment_(events|reversals)_/);
    await w.db.exec('rollback');
  });

  it('the six are sufficient whatever order the cascades run in (orders forced by re-creating cascade keys inside rolled-back transactions)', async () => {
    const w = await world();
    const t = await rich(w);
    await w.users.asAdmin();
    await w.db.exec(TEST_DELETE);
    // re-creating a key gives its cascade a later internal trigger, which moves that child to the end of the cascade order
    const recreate: Record<string, string> = {
      members_last: `alter table public.trip_members drop constraint trip_members_trip_id_fkey; alter table public.trip_members add constraint trip_members_trip_id_fkey foreign key (trip_id) references public.trips (id) on delete cascade;`,
      repayments_last: `alter table public.repayments drop constraint repayments_trip_id_fkey; alter table public.repayments add constraint repayments_trip_id_fkey foreign key (trip_id) references public.trips (id) on delete cascade;`,
      events_and_invites_last: `alter table public.trip_member_events drop constraint trip_member_events_trip_id_fkey; alter table public.trip_member_events add constraint trip_member_events_trip_id_fkey foreign key (trip_id) references public.trips (id) on delete cascade;
        alter table public.trip_invites drop constraint trip_invites_trip_id_fkey; alter table public.trip_invites add constraint trip_invites_trip_id_fkey foreign key (trip_id) references public.trips (id) on delete cascade;`,
      polls_options_last: `alter table public.trip_poll_options drop constraint trip_poll_options_poll_id_fkey; alter table public.trip_poll_options add constraint trip_poll_options_poll_id_fkey foreign key (poll_id) references public.trip_polls (id) on delete cascade;`,
    };
    for (const [label, ddl] of [['natural', ''], ...Object.entries(recreate), ['all_reordered', Object.values(recreate).join('\n')]] as const) {
      await w.db.exec('begin');
      if (ddl) await w.db.exec(ddl);
      const msg = await w.db.query(`select public.test_only_delete_deferring($1, $2)`, [t, list(NAMED)]).then(() => 'deleted', (e: Error) => e.message);
      const left = msg === 'deleted' ? (await w.db.query<{ n: number }>(`select count(*)::int n from public.trip_members where trip_id=$1`, [t])).rows[0]!.n : -1;
      await w.db.exec('rollback');
      expect(`${label}: ${msg} (${left})`).toBe(`${label}: deleted (0)`);
    }
    expect(await w.snapshot(t)).toMatchObject({ trips: 1 }); // all rolled back
  });

  it('a failure after the delete rolls everything back: rows, Vault secrets, cover files and clean-up records are exactly as before', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Fragile');
    const a = await w.me(t, w.asha);
    await w.expense(w.asha, t, a, [a], 1000);
    await w.as(w.asha, 'select * from public.create_invite($1, null, 168)', [t]);
    await w.as(null, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${t}/${randomUUID()}.jpg`]);
    const before = await w.snapshot(t);
    const secrets = (await w.as<{ n: number }>(null, `select count(*)::int n from vault.secrets`))[0]!.n;
    // inject a failure that happens only after the trip row has been deleted
    await w.users.asAdmin();
    await w.db.exec(`create function public.test_only_boom() returns trigger language plpgsql as $$ begin raise exception 'injected failure'; end $$;
                      create trigger test_only_boom after delete on public.trips for each row execute function public.test_only_boom();`);
    expect(await w.err(w.del(w.asha, t, 'Fragile'))).toMatch(/injected failure/);
    expect(await w.snapshot(t)).toEqual(before);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from vault.secrets`))[0]!.n).toBe(secrets);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_cover_cleanups`))[0]!.n).toBe(0);
    expect((await w.as<{ n: number }>(null, `select coalesce(sum(hits),0)::int n from public.rate_limit_counters where op='trip_delete'`))[0]!.n).toBe(0);
  });

  it('the append-only audit tables and the collaboration marker still refuse direct changes after #30', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'A');
    await w.guest(w.asha, t, 'Gita');
    await w.users.asAdmin();
    await expect(w.db.query(`delete from public.trip_member_events where trip_id=$1`, [t])).rejects.toThrow(/append-only/);
    await expect(w.db.query(`update public.trip_member_events set action=action where trip_id=$1`, [t])).rejects.toThrow(/append-only/);
    await expect(w.db.exec(`truncate public.expense_revisions`)).rejects.toThrow(/append-only/);
    await expect(w.db.exec(`truncate public.repayment_events`)).rejects.toThrow(/append-only/);
  });

  it('20 successful deletions an hour; refused and failed attempts do not count', async () => {
    const w = await world({ rateLimits: true });
    const reset = () => w.as(null, `delete from public.rate_limit_counters where op like 'create_trip%'`);
    // failed attempts first: they never count
    const keep = await w.trip(w.asha, 'Keep');
    await w.as(null, `update public.trips set budget_minor = 1 where id=$1`, [keep]);
    for (let i = 0; i < 5; i++) expect(await w.err(w.del(w.asha, keep, 'wrong'))).toMatch(/confirm_name_mismatch/);
    for (let i = 0; i < 20; i++) {
      if (i % 10 === 0) await reset();
      const t = await w.trip(w.asha, `T${i}`);
      expect((await w.del(w.asha, t))[0].deleted).toBe(true);
    }
    await reset();
    const last = await w.trip(w.asha, 'Last');
    const e = await w.del(w.asha, last).then(() => null, (x: any) => x);
    expect(e?.message).toBe('rate_limited');
    expect(e?.code).toBe('PT429');
    expect(await w.snapshot(last)).toMatchObject({ trips: 1 });
  });
});

describe('migration #30: cover photo clean-up after commit', () => {
  const put = (w: Awaited<ReturnType<typeof world>>, bucket: string, name: string) => w.as(null, `insert into storage.objects (bucket_id, name) values ($1, $2)`, [bucket, name]);
  const exists = async (w: Awaited<ReturnType<typeof world>>, name: string) => (await w.as<{ n: number }>(null, `select count(*)::int n from storage.objects where name=$1`, [name]))[0]!.n === 1;
  const removeAs = async (w: Awaited<ReturnType<typeof world>>, who: string, bucket: string, name: string) => {
    await w.users.asUser(who);
    try { return (await w.db.query(`delete from storage.objects where bucket_id=$1 and name=$2`, [bucket, name])).affectedRows; } finally { await w.users.asAdmin(); }
  };

  it('a refused deletion records nothing and the cover stays; a successful one lists exactly this trip\'s files for this person', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Covered');
    const a = await w.me(t, w.asha);
    const other = await w.trip(w.asha, 'Other');
    const c1 = `${t}/${randomUUID()}.jpg`;
    const c2 = `${t}/${randomUUID()}.jpg`;
    const otherCover = `${other}/${randomUUID()}.jpg`;
    const avatar = `${w.asha}/${randomUUID()}.jpg`;
    for (const [b, n] of [['trip-covers', c1], ['trip-covers', c2], ['trip-covers', otherCover], ['avatars', avatar]] as const) await put(w, b, n);
    const g = await w.guest(w.asha, t, 'Gita');
    await w.expense(w.asha, t, a, [a, g], 1000); // unsettled: refused
    expect(await w.err(w.del(w.asha, t, 'Covered'))).toMatch(/unsettled_balances/);
    expect(await exists(w, c1)).toBe(true);
    expect(await w.as(w.asha, `select * from public.list_my_cover_cleanups()`)).toEqual([]);
    // settle and delete
    await w.as(w.asha, 'select * from public.create_attested_repayment($1, $2, $3, $4, 500, $5, null)', [t, randomUUID(), g, a, 'cash']);
    const res = (await w.del(w.asha, t, 'Covered'))[0];
    expect(res.cleanup_paths.sort()).toEqual([c1, c2].sort());
    expect((await w.as<{ object_path: string }>(w.asha, `select * from public.list_my_cover_cleanups()`)).map((r) => r.object_path).sort()).toEqual([c1, c2].sort());
    expect(await w.as(w.ravi, `select * from public.list_my_cover_cleanups()`)).toEqual([]);
    // the files are still there (Storage files are removed by the app after commit)
    expect(await exists(w, c1)).toBe(true);
  });

  it('only the listed paths, only by that person, only in trip-covers; completing is checked against Storage and is idempotent', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Covered');
    const other = await w.trip(w.asha, 'Other');
    const c1 = `${t}/${randomUUID()}.jpg`;
    const otherCover = `${other}/${randomUUID()}.jpg`;
    const avatarRavi = `${w.ravi}/${randomUUID()}.jpg`;
    await put(w, 'trip-covers', c1);
    await put(w, 'trip-covers', otherCover);
    await put(w, 'avatars', avatarRavi);
    await w.del(w.asha, t);
    // another person cannot use Asha's clean-up record
    expect(await removeAs(w, w.ravi, 'trip-covers', c1)).toBe(0);
    // Asha cannot delete another trip's cover (not listed; the trip is not hers to clean) nor someone's avatar through this path
    await w.as(null, `insert into public.trip_members (trip_id, user_id, display_name, role, status) values ($1,$2,'Ravi','admin','active')`, [other, w.ravi]);
    await w.as(null, `update public.trips set status='archived' where id=$1`, [other]); // the normal admin delete policy does not apply to archived trips
    expect(await removeAs(w, w.asha, 'trip-covers', otherCover)).toBe(0);
    expect(await removeAs(w, w.asha, 'avatars', avatarRavi)).toBe(0);
    // a path name in the wrong bucket is not covered either
    await w.as(null, `insert into public.trip_cover_cleanups (object_path, owner_id) values ($1, $2)`, [`${w.ravi}/${avatarRavi.split('/')[1]}`, w.asha]);
    expect(await removeAs(w, w.asha, 'avatars', avatarRavi)).toBe(0);
    await w.as(null, `delete from public.trip_cover_cleanups where object_path=$1`, [avatarRavi]);
    // completing before the file is gone keeps the record (so it is retried)
    expect((await w.as<any>(w.asha, `select public.complete_cover_cleanup($1) ok`, [c1]))[0].ok).toBe(false);
    expect(await removeAs(w, w.asha, 'trip-covers', c1)).toBe(1);
    expect(await removeAs(w, w.asha, 'trip-covers', c1)).toBe(0); // a repeat finds nothing and is harmless
    expect((await w.as<any>(w.asha, `select public.complete_cover_cleanup($1) ok`, [c1]))[0].ok).toBe(true);
    expect((await w.as<any>(w.asha, `select public.complete_cover_cleanup($1) ok`, [c1]))[0].ok).toBe(true);
    expect(await w.as(w.asha, `select * from public.list_my_cover_cleanups()`)).toEqual([]);
    expect(await exists(w, otherCover)).toBe(true);
    expect(await exists(w, avatarRavi)).toBe(true);
  });

  it('after the trip is gone nobody can upload into its folder, and its old files no longer count toward the per-account cover quota', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Gone');
    await put(w, 'trip-covers', `${t}/${randomUUID()}.jpg`);
    await w.del(w.asha, t);
    await w.users.asUser(w.asha);
    await expect(w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${t}/${randomUUID()}.jpg`])).rejects.toThrow(/row-level security/);
    await w.users.asAdmin();
    // the per-account quota (#29) counts covers in trips the person administers: a deleted trip is not one of them
    const counted = (await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_members m join storage.objects o on o.bucket_id='trip-covers' and o.name like m.trip_id::text || '/%' where m.user_id=$1 and m.status='active' and m.role='admin'`, [w.asha]))[0]!.n;
    expect(counted).toBe(0);
  });
});

describe('migration #30: concurrency (what one connection can prove)', () => {
  it('delete_trip and every writer take the same trip-row lock first; the upload check share-locks it', async () => {
    const w = await world();
    const def = async (f: string) => (await w.as<{ d: string }>(null, `select pg_get_functiondef(p.oid) d from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1`, [f])).map((r) => r.d);
    const [d] = await def('delete_trip');
    // the lock comes before the eligibility re-check and before the delete
    const lock = d!.search(/from public\.trips t where t\.id = p_trip_id for update/);
    expect(lock).toBeGreaterThan(0);
    expect(d!.indexOf('trip_deletion_state(p_trip_id, v_uid)')).toBeGreaterThan(lock);
    expect(d!.indexOf('delete from public.trips')).toBeGreaterThan(lock);
    expect(d!).not.toMatch(/set constraints all/i);
    const [u] = await def('trip_cover_can_upload');
    expect(u!).toMatch(/for share/);
  });

  it('second caller after the first, in both orders: a writer after the deletion is told the trip does not exist; a deletion after a writer re-checks what it wrote', async () => {
    const w = await world();
    // writer first: a guest's expense makes the balance non-zero, so the following deletion is refused
    const t = await w.trip(w.asha, 'Race');
    const a = await w.me(t, w.asha);
    const g = await w.guest(w.asha, t, 'Gita');
    expect((await w.eligibility(w.asha, t)).eligible).toBe(true); // what a screen saw a moment ago
    await w.expense(w.asha, t, a, [a, g], 1000);
    expect(await w.err(w.del(w.asha, t, 'Race'))).toMatch(/unsettled_balances/);
    // a join request arriving first blocks the deletion too
    const t2 = await w.trip(w.asha, 'Race2');
    const inv = (await w.as<any>(w.asha, 'select * from public.create_invite($1, null, 168)', [t2]))[0];
    await w.as(w.sam, 'select * from public.request_to_join($1)', [inv.token]);
    expect(await w.err(w.del(w.asha, t2))).toMatch(/pending_join_requests/);
    // deletion first: every later writer gets trip_not_found / an invalid link
    const t3 = await w.trip(w.asha, 'Race3');
    const a3 = await w.me(t3, w.asha);
    const inv3 = (await w.as<any>(w.asha, 'select * from public.create_invite($1, null, 168)', [t3]))[0];
    await w.del(w.asha, t3);
    expect(await w.err(w.expense(w.asha, t3, a3, [a3], 100))).toMatch(/trip_not_found/);
    expect(await w.err(w.guest(w.asha, t3, 'Late'))).toMatch(/trip_not_found/);
    expect(await w.err(w.as(w.asha, 'select * from public.create_invite($1, null, 168)', [t3]))).toMatch(/trip_not_found/);
    expect(await w.err(w.as(w.sam, 'select * from public.request_to_join($1)', [inv3.token]))).toMatch(/invite_invalid|trip_not_found|not_found/);
    expect(await w.err(w.as(w.asha, `select public.add_task($1, 'x', null, null, null)`, [t3]))).toMatch(/trip_not_found|not_found/);
    // PENDING LIVE VERIFICATION: truly simultaneous sessions (a writer blocked on the row lock while delete_trip holds it) need a real PostgreSQL
    // server with two connections; PGlite has one. See docs/TRIP_DELETION_DESIGN.md and the manual checklist.
  });
});

describe('migration #30: security review follow-ups', () => {
  const cover = (t: string) => `${t}/${randomUUID()}.jpg`;

  it('orphaned cover files of deleted trips keep counting toward the account cover quota until they are really removed', async () => {
    const w = await world();
    const put = (who: string, name: string) => w.as(who, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [name]).then(() => 'ok', (e: Error) => e.message);
    // a hostile client creates trips, uploads covers, deletes the trips and NEVER runs the clean-up
    const files: string[] = [];
    for (let i = 0; i < 6; i++) {
      const t = await w.trip(w.asha, `Orphan ${i}`);
      for (let k = 0; k < 4; k++) { const f = cover(t); files.push(f); await w.as(null, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [f]); }
      await w.del(w.asha, t); // 4 files each: 24 orphans after six trips
      await w.as(null, `delete from public.rate_limit_counters`);
    }
    expect(files.length).toBe(24);
    const t = await w.trip(w.asha, 'Fresh');
    // every file is still in Storage and still listed: the quota counts them, so one more upload is refused
    expect(await put(w.asha, cover(t))).toMatch(/row-level security/);
    // the honest client removes the files and completes the records: the allowance returns
    for (const f of files.slice(0, 4)) {
      await w.as(null, `delete from storage.objects where name=$1`, [f]);
      await w.as(w.asha, `select public.complete_cover_cleanup($1)`, [f]);
    }
    await w.as(null, `delete from public.rate_limit_counters`);
    expect(await put(w.asha, cover(t))).toBe('ok');
  });

  it('a clean-up record cannot be turned against a later object: records only ever name paths inside a deleted trip folder, and the folder cannot be reused', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'Gone');
    const f = cover(t);
    await w.as(null, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [f]);
    await w.del(w.asha, t);
    // nobody can create a trip with a chosen id, and uploads into the deleted folder are refused, so the listed names stay unique to the deleted trip
    await expect(w.as(w.asha, `insert into public.trips (id, name, destination, start_date, end_date, created_by) values ($1,'x','y','2026-12-27','2026-12-28',$2)`, [t, w.asha])).rejects.toThrow(/permission denied/);
    await expect(w.as(w.asha, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [cover(t)])).rejects.toThrow(/row-level security/);
    const rows = await w.as<{ object_path: string }>(null, `select object_path from public.trip_cover_cleanups`);
    expect(rows.every((r) => r.object_path.startsWith(`${t}/`))).toBe(true);
    // a second deletion request records nothing new, a repeat of the whole clean-up is harmless
    expect(await w.err(w.del(w.asha, t))).toMatch(/trip_not_found/);
    expect((await w.as<{ n: number }>(null, `select count(*)::int n from public.trip_cover_cleanups`))[0]!.n).toBe(1);
  });

  it('#30 changes nothing about existing permissions, policies, triggers or function rights: it only adds', async () => {
    const { migrationFiles, readMigration, SUPABASE_STAND_IN } = await import('./harness');
    const { PGlite } = await import('@electric-sql/pglite');
    const build = async (upTo30: boolean) => {
      const db = new PGlite();
      await db.exec(SUPABASE_STAND_IN);
      for (const f of migrationFiles().filter((x) => upTo30 || !x.startsWith('20261211130000'))) await db.exec(readMigration(f));
      return db;
    };
    const snap = async (db: any) => {
      const q = async (sql: string) => (await db.query(sql)).rows.map((r: any) => JSON.stringify(r));
      return {
        tableGrants: await q(`select grantee, table_schema, table_name, privilege_type from information_schema.role_table_grants where table_schema in ('public','storage') and grantee in ('anon','authenticated','PUBLIC') order by 1,2,3,4`),
        columnGrants: await q(`select grantee, table_name, column_name, privilege_type from information_schema.role_column_grants where table_schema='public' and grantee in ('anon','authenticated','PUBLIC') order by 1,2,3,4`),
        policies: await q(`select schemaname, tablename, policyname, permissive, roles::text r, cmd, qual, with_check from pg_policies order by 1,2,3`),
        rls: await q(`select relname, relrowsecurity, relforcerowsecurity from pg_class where relnamespace in ('public'::regnamespace) and relkind='r' order by 1`),
        triggers: await q(`select c.relname t, g.tgname n, pg_get_triggerdef(g.oid) d from pg_trigger g join pg_class c on c.oid=g.tgrelid where c.relnamespace='public'::regnamespace and not g.tgisinternal order by 1,2`),
        functions: await q(`select proname, pg_get_function_identity_arguments(oid) a, prosecdef, proacl::text acl, md5(pg_get_functiondef(oid)) h from pg_proc where pronamespace='public'::regnamespace order by 1,2`),
      };
    };
    const before = await snap(await build(false));
    const after = await snap(await build(true));
    for (const k of Object.keys(before) as (keyof typeof before)[]) {
      const removed = before[k].filter((x: string) => !after[k].includes(x));
      // the only existing things that change are the foreign keys (not in these views) and trip_cover_can_upload (redefined on purpose)
      const allowed = k === 'functions' ? removed.filter((x: string) => /"proname":"(trip_cover_can_upload|upload_within_limits)"/.test(x)) : [];
      expect(removed.filter((x: string) => !allowed.includes(x)), `${k}: existing entries changed or removed`).toEqual([]);
    }
    const added = (k: keyof typeof before) => after[k].filter((x: string) => !before[k].includes(x));
    expect(added('tableGrants')).toEqual([]);        // no new table right for anon/authenticated
    expect(added('columnGrants')).toEqual([]);
    expect(added('policies').map((x: string) => JSON.parse(x).policyname).sort()).toEqual(['trip_covers_delete_cleanup', 'trip_covers_select_cleanup']);
    expect(added('triggers')).toEqual([]);           // no trigger added, none removed or disabled
    expect(added('rls').length).toBe(1);             // only the new clean-up table (row-level security on)
    expect(JSON.parse(added('rls')[0]!)).toMatchObject({ relname: 'trip_cover_cleanups', relrowsecurity: true });
  }, 120_000);

  it('every function that deletes or discloses on behalf of a caller refuses a signed-out caller on the server', async () => {
    const w = await world();
    const t = await w.trip(w.asha, 'X');
    await w.users.asAnon();
    for (const sql of [`select * from public.delete_trip('${t}', null)`, `select * from public.get_trip_deletion_eligibility('${t}')`, `select public.complete_cover_cleanup('${t}/a.jpg')`, `select * from public.list_my_cover_cleanups()`]) {
      await expect(w.db.query(sql), sql).rejects.toThrow(/permission denied/);
    }
    await w.users.asAdmin();
    // reached with no account at all (a definer function run by the owner role): they still answer "not authenticated", never act
    for (const sql of [`select * from public.delete_trip('${t}', null)`, `select * from public.get_trip_deletion_eligibility('${t}')`, `select public.complete_cover_cleanup('${t}/a.jpg')`]) {
      await expect(w.db.query(sql), sql).rejects.toThrow(/not_authenticated/);
    }
    expect((await w.snapshot(t)).trips).toBe(1);
  });
});
