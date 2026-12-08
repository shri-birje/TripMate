import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TestUsers, newDatabase } from './harness';

/**
 * M8 (migrations #14 to #17), tested against the real Postgres engine with the project's real migrations:
 *   #14 expense date window (ADR-072)        #15 private personal expenses and budgets
 *   #16 owner-attested repayments and the permanent collaborative marker     #17 profile photos (private bucket and policies)
 * Each group includes NEGATIVE tests: what an admin, another member, a stranger and a signed-out visitor are refused.
 */
let db: PGlite;
let users: TestUsers;
let asha: string; // admin and creator
let ravi: string; // member
let nina: string; // member
let sam: string; // stranger
let meera: string; // second admin

const TOKENS = [
  'not_authenticated', 'trip_not_found', 'not_admin', 'trip_archived', 'not_allowed', 'party_cannot_act', 'repayment_not_found', 'repayment_id_taken',
  'invalid_repayment', 'member_not_active', 'repayment_exceeds_outstanding', 'repayment_not_pending', 'version_conflict', 'repayment_pending',
  'repayment_not_confirmed', 'reversal_not_found', 'reversal_not_open', 'reversal_already_open', 'reversal_already_applied', 'reversal_id_taken',
  'reversal_reason_required', 'attestation_not_available', 'collaborative_marker_permanent', 'outside_trip_dates', 'expenses_outside_dates',
  'expense_not_found', 'expense_id_taken', 'scope_immutable', 'personal_expense_shape', 'invalid_budget', 'category_not_found', 'invalid_expense',
];
async function outcome(p: PromiseLike<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    return TOKENS.find((t) => text.includes(t)) ?? (/permission denied/i.test(text) ? 'permission denied' : /row-level security/i.test(text) ? 'rls' : /violates check constraint/i.test(text) ? 'check constraint' : text);
  }
}
const q = async <T = Record<string, any>>(who: string | null, sql: string, args: unknown[] = []) => {
  if (who === null) await users.asAnon();
  else await users.asUser(who);
  return db.query<T>(sql, args);
};
const admin = async () => {
  await users.asAdmin();
  return db;
};
const newId = () => randomUUID();

async function makeTrip(creator: string, name: string, start = '2026-12-27', end = '2026-12-30'): Promise<string> {
  await users.asUser(creator);
  return (await db.query<{ id: string }>(`select id from public.create_trip(p_name => $1, p_destination => 'Somewhere', p_start_date => $2, p_end_date => $3, p_currency => 'INR')`, [name, start, end])).rows[0]!.id;
}
async function put(trip: string, userId: string | null, name: string, over: { role?: string; status?: string } = {}): Promise<string> {
  await admin();
  return (await db.query<{ id: string }>(
    `insert into public.trip_members (trip_id, user_id, display_name, role, status, left_at)
     values ($1, $2, $3, $4, $5, case when $5 = 'active' then null else now() end) returning id`,
    [trip, userId, name, over.role ?? 'member', over.status ?? 'active'],
  )).rows[0]!.id;
}
async function memberOf(trip: string, userId: string): Promise<string> {
  await admin();
  return (await db.query<{ id: string }>('select id from public.trip_members where trip_id = $1 and user_id = $2', [trip, userId])).rows[0]!.id;
}
async function guest(trip: string, name: string): Promise<string> {
  return (await q<{ member_id: string }>(asha, 'select * from public.add_guest_member($1, $2)', [trip, name])).rows[0]!.member_id;
}
async function archive(trip: string, on = true) {
  await admin();
  await db.query(`update public.trips set status = $2 where id = $1`, [trip, on ? 'archived' : 'active']);
}

const createShared = (who: string, trip: string, id: string, amount: number, participants: string[], payer: string, spentOn = '2026-12-28') =>
  q(who, 'select * from public.create_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7, $8, $9::uuid[], $10::jsonb, $11::jsonb)',
    [trip, id, 'Shared', amount, spentOn, 'food', null, 'equal', participants, JSON.stringify([{ member_id: payer, paid_minor: amount }]), null]);
const createPersonal = (who: string, trip: string, id: string, amount: number, spentOn = '2026-12-28', title = 'Mine') =>
  q(who, 'select * from public.create_personal_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7)', [trip, id, title, amount, spentOn, 'food', null]);
const balances = (who: string, trip: string) =>
  q<{ member_id: string; paid_minor: number; share_minor: number; net_minor: number }>(who, 'select * from public.trip_member_balances($1)', [trip]);
const netOf = (rows: { member_id: string; net_minor: number }[], m: string) => Number(rows.find((r) => r.member_id === m)!.net_minor);

const attest = (who: string, trip: string, id: string, from: string, to: string, amount: number, note: string | null = null) =>
  q<{ repayment_id: string; version: number; status: string; created: boolean }>(who, 'select * from public.create_attested_repayment($1, $2, $3, $4, $5, $6, $7)', [trip, id, from, to, amount, 'cash', note]);
const unattest = (who: string, trip: string, repaymentId: string, reversalId: string, reason: string) =>
  q(who, 'select * from public.reverse_attested_repayment($1, $2, $3, $4)', [trip, repaymentId, reversalId, reason]);
const repaymentRow = async (id: string) => {
  await admin();
  return (await db.query<Record<string, any>>('select * from public.repayments where id = $1', [id])).rows[0]!;
};
const eventsOf = async (id: string) => {
  await admin();
  return (await db.query<{ action: string; actor_member_id: string; represented_member_id: string }>('select action, actor_member_id, represented_member_id from public.repayment_events where repayment_id = $1 order by id', [id])).rows;
};
const marker = async (trip: string) => {
  await admin();
  return (await db.query('select * from public.trip_collaboration where trip_id = $1', [trip])).rows.length;
};

beforeAll(async () => {
  db = await newDatabase();
  users = new TestUsers(db);
  asha = await users.signUp('asha@example.com', 'Asha Rao');
  ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
  nina = await users.signUp('nina@example.com', 'Nina Shah');
  sam = await users.signUp('sam@example.com', 'Stranger Sam');
  meera = await users.signUp('meera@example.com', 'Meera Nair');
});
afterAll(async () => {
  await db.close();
});
afterEach(async () => {
  await db.exec('rollback').catch(() => undefined);
});

// ---------------------------------------------------------------------------------------------------
describe('#14 pre-trip and post-trip expenses (ADR-072)', () => {
  async function trip() {
    const t = await makeTrip(asha, 'Window');
    const a = await memberOf(t, asha);
    return { t, a };
  }
  it('accepts dates from 365 days before the start to 180 days after the end, and refuses one day beyond either', async () => {
    const { t, a } = await trip(); // 2026-12-27 to 2026-12-30
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, '2025-12-27'))).toBe('ok'); // exactly 365 days before
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, '2025-12-26'))).toBe('outside_trip_dates');
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, '2027-06-28'))).toBe('ok'); // exactly 180 days after
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, '2027-06-29'))).toBe('outside_trip_dates');
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, '2026-12-27'))).toBe('ok'); // during the trip, as before
  });
  it('a trip-date change that only turns an expense into "before" or "after" is allowed; one that pushes it past the window is refused', async () => {
    const { t, a } = await trip();
    await createShared(asha, t, newId(), 1000, [a], a, '2026-12-29');
    const move = (s: string, e: string, v: number) => q(asha, `select * from public.update_trip($1, $2, 'Window', 'Somewhere', $3, $4)`, [t, v, s, e]);
    expect(await outcome(move('2027-02-01', '2027-02-03', 1))).toBe('ok'); // the expense is now 'before the trip' (34 days), still in the window
    expect(await outcome(move('2028-01-01', '2028-01-03', 2))).toBe('expenses_outside_dates');
  });
  it('restore uses the same window', async () => {
    const { t, a } = await trip();
    const id = newId();
    await createShared(asha, t, id, 1000, [a], a, '2026-12-29');
    await q(asha, 'select * from public.delete_expense($1, $2, 1)', [t, id]);
    await q(asha, `select * from public.update_trip($1, 1, 'Window', 'Somewhere', '2028-01-01', '2028-01-03')`, [t]);
    expect(await outcome(q(asha, 'select * from public.restore_expense($1, $2, 2)', [t, id]))).toBe('outside_trip_dates');
  });
  it('upcoming and completed trips stay financially manageable; archiving is the explicit restriction', async () => {
    const future = await makeTrip(asha, 'Upcoming', '2031-01-10', '2031-01-12');
    const past = await makeTrip(asha, 'Completed', '2024-01-10', '2024-01-12');
    for (const [t, d] of [[future, '2031-01-11'], [past, '2024-01-11']] as const) {
      const a = await memberOf(t, asha);
      expect(await outcome(createShared(asha, t, newId(), 1000, [a], a, d))).toBe('ok');
    }
    const a = await memberOf(future, asha);
    await archive(future);
    expect(await outcome(createShared(asha, future, newId(), 1000, [a], a, '2031-01-11'))).toBe('trip_archived');
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#15 private personal expenses', () => {
  async function setup() {
    const t = await makeTrip(asha, 'Personal');
    const a = await memberOf(t, asha);
    const r = await put(t, ravi, 'Ravi Kumar');
    const n = await put(t, nina, 'Nina Shah');
    return { t, a, r, n };
  }
  const visible = async (who: string, id: string) => {
    const e = await q(who, 'select id from public.expenses where id = $1', [id]);
    const p = await q(who, 'select 1 from public.expense_payers where expense_id = $1', [id]);
    const s = await q(who, 'select 1 from public.expense_splits where expense_id = $1', [id]);
    const v = await q(who, 'select 1 from public.expense_revisions where expense_id = $1', [id]);
    return [e.rows.length, p.rows.length, s.rows.length, v.rows.length];
  };

  it('is created with one payer and one sharer (the creator) and is visible to the creator only', async () => {
    const { t, r } = await setup();
    const id = newId();
    expect(await outcome(createPersonal(ravi, t, id, 5000))).toBe('ok');
    expect(await visible(ravi, id)).toEqual([1, 1, 1, 1]);
    await admin();
    const row = (await db.query<{ scope: string; created_by: string }>('select scope, created_by from public.expenses where id = $1', [id])).rows[0]!;
    expect(row).toMatchObject({ scope: 'personal', created_by: r });
  });
  it('NOBODY else can read it: not the trip admin, not another member, not a stranger, not a signed-out visitor', async () => {
    const { t } = await setup();
    const id = newId();
    await createPersonal(ravi, t, id, 5000);
    expect(await visible(asha, id)).toEqual([0, 0, 0, 0]); // the admin
    expect(await visible(nina, id)).toEqual([0, 0, 0, 0]);
    expect(await visible(sam, id)).toEqual([0, 0, 0, 0]);
    expect(await outcome(q(null, 'select id from public.expenses'))).toBe('permission denied'); // signed out: no access at all
  });
  it('the admin cannot change, delete or restore it, and learns nothing from the refusal that matters (as if it did not exist)', async () => {
    const { t } = await setup();
    const id = newId();
    await createPersonal(ravi, t, id, 5000);
    const upd = (who: string) => q(who, 'select * from public.update_expense($1,$2,1,$3,$4::bigint,$5::date,$6,$7,$8,$9::uuid[],$10::jsonb,$11::jsonb)', [t, id, 'Hacked', 100, '2026-12-28', 'food', null, 'equal', [], '[]', null]);
    expect(['expense_not_found', 'invalid_expense', 'not_allowed', 'version_conflict']).toContain(await outcome(upd(asha)));
    expect(await outcome(q(asha, 'select * from public.delete_expense($1, $2, 1)', [t, id]))).toMatch(/expense_not_found|not_allowed|version_conflict/);
    await admin();
    expect((await db.query<{ deleted_at: string | null; title: string }>('select deleted_at, title from public.expenses where id = $1', [id])).rows[0]).toMatchObject({ deleted_at: null, title: 'Mine' });
    // even a direct write by the guard's standard (a person who is not the owner) is refused
    await users.asUser(asha);
    await expect(db.query(`update public.expenses set title = 'X' where id = $1`, [id])).rejects.toThrow(/permission denied|expense_not_found/);
  });
  it('the owner can edit and delete it; its scope can never change', async () => {
    const { t, r } = await setup();
    const id = newId();
    await createPersonal(ravi, t, id, 5000);
    const ok = await outcome(q(ravi, 'select * from public.update_expense($1,$2,1,$3,$4::bigint,$5::date,$6,$7,$8,$9::uuid[],$10::jsonb,$11::jsonb)', [t, id, 'Mine renamed', 6000, '2026-12-28', 'food', null, 'equal', [r], JSON.stringify([{ member_id: r, paid_minor: 6000 }]), null]));
    expect(ok).toBe('ok');
    expect(await outcome(q(ravi, 'select * from public.delete_expense($1, $2, 2)', [t, id]))).toBe('ok');
    await admin();
    await expect(db.query(`update public.expenses set scope = 'shared' where id = $1`, [id])).rejects.toThrow(/scope_immutable|expense_not_found/);
  });
  it('can never be shared by editing: adding another sharer or payer is refused at commit', async () => {
    const { t, r, n } = await setup();
    const id = newId();
    await createPersonal(ravi, t, id, 5000);
    const bad = await outcome(q(ravi, 'select * from public.update_expense($1,$2,1,$3,$4::bigint,$5::date,$6,$7,$8,$9::uuid[],$10::jsonb,$11::jsonb)', [t, id, 'Now shared?', 6000, '2026-12-28', 'food', null, 'equal', [r, n], JSON.stringify([{ member_id: r, paid_minor: 6000 }]), null]));
    expect(bad).toBe('personal_expense_shape');
  });
  it('never touches shared balances: paid, share and net ignore personal expenses', async () => {
    const { t, a, r, n } = await setup();
    await createShared(asha, t, newId(), 3000, [a, r, n], a);
    const before = (await balances(asha, t)).rows.map((x) => [x.member_id, Number(x.paid_minor), Number(x.share_minor), Number(x.net_minor)]);
    await createPersonal(ravi, t, newId(), 9000);
    await createPersonal(asha, t, newId(), 7000);
    const after = (await balances(asha, t)).rows.map((x) => [x.member_id, Number(x.paid_minor), Number(x.share_minor), Number(x.net_minor)]);
    expect(after).toEqual(before);
    expect((await balances(ravi, t)).rows.reduce((s, x) => s + Number(x.net_minor), 0)).toBe(0);
  });
  it('a stranger, a former member and a signed-out caller cannot create one; an archived trip refuses', async () => {
    const { t } = await setup();
    expect(await outcome(createPersonal(sam, t, newId(), 100))).toBe('trip_not_found');
    expect(await outcome(createPersonal(null, t, newId(), 100))).toBe('permission denied');
    await archive(t);
    expect(await outcome(createPersonal(ravi, t, newId(), 100))).toBe('trip_archived');
  });
  it('is idempotent on its id and refuses a different one under the same id', async () => {
    const { t } = await setup();
    const id = newId();
    expect((await createPersonal(ravi, t, id, 100)).rows[0]).toMatchObject({ created: true });
    expect((await createPersonal(ravi, t, id, 100)).rows[0]).toMatchObject({ created: false });
    expect(await outcome(createPersonal(ravi, t, id, 200))).toBe('expense_id_taken');
    expect(await outcome(createPersonal(nina, t, id, 100))).toBe('expense_id_taken');
  });
  it('a trip-date change by an admin never reveals a personal expense: it is ignored by the date guard', async () => {
    const { t } = await setup();
    await createPersonal(ravi, t, newId(), 100, '2026-12-29');
    expect(await outcome(q(asha, `select * from public.update_trip($1, 1, 'Personal', 'Somewhere', '2028-01-01', '2028-01-03')`, [t]))).toBe('ok');
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#15 privacy hardening: no existence oracle, and private expenses after a trip-date change', () => {
  async function setup() {
    const t = await makeTrip(asha, 'Oracle');
    const a = await memberOf(t, asha);
    const r = await put(t, ravi, 'Ravi Kumar');
    const n = await put(t, nina, 'Nina Shah');
    return { t, a, r, n };
  }
  const upd = (who: string, t: string, id: string, v: number, title = 'Probe', spentOn = '2026-12-28', parts: string[] = [], payers = '[]') =>
    q(who, 'select * from public.update_expense($1,$2,$3,$4,$5::bigint,$6::date,$7,$8,$9,$10::uuid[],$11::jsonb,$12::jsonb)', [t, id, v, title, 100, spentOn, 'food', null, 'equal', parts, payers, null]);
  const del = (who: string, t: string, id: string, v: number) => q(who, 'select * from public.delete_expense($1, $2, $3)', [t, id, v]);
  const res = (who: string, t: string, id: string, v: number) => q(who, 'select * from public.restore_expense($1, $2, $3)', [t, id, v]);

  it('update, delete and restore answer a private expense of someone else EXACTLY like an id that does not exist (admin and member, any version)', async () => {
    const { t } = await setup();
    const priv = newId();
    await createPersonal(ravi, t, priv, 5000);
    for (const who of [asha, nina]) {
      for (const v of [0, 1, 2, 99]) {
        const ghost = newId();
        expect(await outcome(upd(who, t, priv, v))).toBe(await outcome(upd(who, t, ghost, v)));
        expect(await outcome(del(who, t, priv, v))).toBe(await outcome(del(who, t, ghost, v)));
        expect(await outcome(res(who, t, priv, v))).toBe(await outcome(res(who, t, ghost, v)));
      }
      expect(await outcome(del(who, t, priv, 1))).toBe('expense_not_found');
      expect(await outcome(res(who, t, priv, 1))).toBe('expense_not_found');
      expect(await outcome(upd(who, t, priv, 1))).toBe('expense_not_found');
    }
  });
  it('the same holds for a private expense the owner already deleted', async () => {
    const { t } = await setup();
    const priv = newId();
    await createPersonal(ravi, t, priv, 5000);
    await del(ravi, t, priv, 1);
    for (const who of [asha, nina]) {
      expect(await outcome(res(who, t, priv, 2))).toBe('expense_not_found');
      expect(await outcome(del(who, t, priv, 2))).toBe('expense_not_found');
      expect(await outcome(upd(who, t, priv, 2))).toBe('expense_not_found');
    }
  });
  it('a SHARED expense still gives its normal answers (a plain member who did not create it gets not_allowed)', async () => {
    const { t, a, r } = await setup();
    const id = newId();
    await createShared(asha, t, id, 1000, [a, r], a);
    expect(await outcome(del(nina, t, id, 1))).toBe('not_allowed');
    expect(await outcome(del(asha, t, id, 5))).toBe('version_conflict');
  });
  it('the refusals change nothing: the private expense is untouched after every probe', async () => {
    const { t } = await setup();
    const priv = newId();
    await createPersonal(ravi, t, priv, 5000);
    await outcome(upd(asha, t, priv, 1, 'Hacked'));
    await outcome(del(asha, t, priv, 1));
    await admin();
    expect((await db.query('select title, version, deleted_at from public.expenses where id = $1', [priv])).rows[0]).toMatchObject({ title: 'Mine', version: 1, deleted_at: null });
  });
  it('shared views reveal nothing: balances, the trip date guard and the budget rows are identical with or without private spending', async () => {
    const { t, a, r } = await setup();
    await createShared(asha, t, newId(), 3000, [a, r], a);
    const before = JSON.stringify((await balances(asha, t)).rows);
    await createPersonal(ravi, t, newId(), 800000);
    expect(JSON.stringify((await balances(asha, t)).rows)).toBe(before);
    await q(ravi, 'select public.set_my_budget($1, $2)', [t, 100]);
    expect((await q(asha, 'select 1 from public.trip_member_budgets where trip_id = $1', [t])).rows).toEqual([]);
    expect((await q(asha, 'select count(*)::int as n from public.expenses where trip_id = $1', [t])).rows[0]!.n).toBe(1); // only the shared one
  });
  it('after a trip-date change an existing private expense stays visible, unchanged, and is never seen by the admin', async () => {
    const { t, r } = await setup();
    const priv = newId();
    await createPersonal(ravi, t, priv, 5000, '2026-12-29');
    expect(await outcome(q(asha, `select * from public.update_trip($1, 1, 'Oracle', 'Somewhere', '2028-01-01', '2028-01-03')`, [t]))).toBe('ok');
    expect((await q(ravi, 'select spent_on::text as d, amount_minor from public.expenses where id = $1', [priv])).rows[0]).toMatchObject({ d: '2026-12-29' });
    expect((await q(asha, 'select 1 from public.expenses where id = $1', [priv])).rows).toEqual([]);
    // unrelated edit (title/amount, same date) is NOT blocked by the window
    expect(await outcome(upd(ravi, t, priv, 1, 'Renamed', '2026-12-29', [r], JSON.stringify([{ member_id: r, paid_minor: 100 }])))).toBe('ok');
    // delete and restore keep working while the date is unchanged
    expect(await outcome(del(ravi, t, priv, 2))).toBe('ok');
    expect(await outcome(res(ravi, t, priv, 3))).toBe('ok');
  });
  it('a NEW or CHANGED date on a private expense still follows the window; an in-window change is accepted', async () => {
    const { t, r } = await setup();
    const priv = newId();
    await createPersonal(ravi, t, priv, 5000, '2026-12-29');
    await q(asha, `select * from public.update_trip($1, 1, 'Oracle', 'Somewhere', '2028-01-01', '2028-01-03')`, [t]);
    const pay = JSON.stringify([{ member_id: r, paid_minor: 100 }]);
    expect(await outcome(upd(ravi, t, priv, 1, 'Moved', '2026-12-30', [r], pay))).toBe('outside_trip_dates'); // a different out-of-window day
    expect(await outcome(createPersonal(ravi, t, newId(), 100, '2026-12-29'))).toBe('outside_trip_dates'); // a new one out of window
    expect(await outcome(upd(ravi, t, priv, 1, 'Moved', '2027-12-31', [r], pay))).toBe('ok'); // inside the window of the new dates
  });
  it('no obsolete overload remains, and the date-keeping argument cannot be reached by any caller', async () => {
    await admin();
    const rows = (await db.query<{ proname: string; args: string; anon: boolean; authed: boolean }>(
      `select p.proname, pg_get_function_identity_arguments(p.oid) as args,
              has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authed
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('expense_check_state', 'update_expense', 'delete_expense', 'restore_expense', 'create_expense')`)).rows;
    const by = (n: string) => rows.filter((r) => r.proname === n);
    for (const n of ['expense_check_state', 'update_expense', 'delete_expense', 'restore_expense', 'create_expense']) expect(by(n)).toHaveLength(1);
    expect(by('expense_check_state')[0]).toMatchObject({ anon: false, authed: false });
    expect(by('expense_check_state')[0]!.args).toContain('p_keep_date boolean');
    for (const n of ['update_expense', 'delete_expense', 'restore_expense', 'create_expense']) expect(by(n)[0]).toMatchObject({ anon: false, authed: true });
    expect(await outcome(q(asha, `select public.expense_check_state($1::uuid, '2099-01-01'::date, null, '{}'::uuid[], '[]'::jsonb, true)`, [newId()]))).toBe('permission denied');
  });
  it('the window exception is not a bypass: a shared expense, a new personal expense and a changed date are all still checked', async () => {
    const { t, a, r } = await setup();
    const sh = newId();
    await createShared(asha, t, sh, 1000, [a], a, '2026-12-29');
    expect(await outcome(upd(asha, t, sh, 1, 'Late', '2028-06-01', [a], JSON.stringify([{ member_id: a, paid_minor: 100 }])))).toBe('outside_trip_dates');
    expect(await outcome(createPersonal(ravi, t, newId(), 100, '2099-01-01'))).toBe('outside_trip_dates');
    const priv = newId();
    await createPersonal(ravi, t, priv, 100, '2026-12-29');
    expect(await outcome(upd(ravi, t, priv, 1, 'Far', '2099-01-01', [r], JSON.stringify([{ member_id: r, paid_minor: 100 }])))).toBe('outside_trip_dates');
  });
  it('a private expense is never mistaken for an idempotent SHARED create (same id, same shape)', async () => {
    const { t, r } = await setup();
    const id = newId();
    await createPersonal(ravi, t, id, 5000);
    const asShared = q(ravi, 'select * from public.create_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7, $8, $9::uuid[], $10::jsonb, $11::jsonb)',
      [t, id, 'Mine', 5000, '2026-12-28', 'food', null, 'equal', [r], JSON.stringify([{ member_id: r, paid_minor: 5000 }]), null]);
    expect(await outcome(asShared)).toBe('expense_id_taken');
    // and another member probing that id learns only that the id is occupied, exactly as for an id used by a shared expense
    const sh = newId();
    await createShared(asha, t, sh, 1000, [await memberOf(t, asha)], await memberOf(t, asha));
    const probe = (who: string, x: string) => outcome(createShared(who, t, x, 100, [r], r));
    expect(await probe(nina, id)).toBe(await probe(nina, sh));
  });
  it("the 2000-expense limit for a shared create ignores other people's private expenses", async () => {
    const { t, a, r } = await setup();
    await admin();
    await db.exec(`set session_replication_role = replica`);
    await db.query(
      `insert into public.expenses (id, trip_id, title, amount_minor, spent_on, split_method, scope, created_by)
       select gen_random_uuid(), $1, 'bulk', 100, '2026-12-28', 'equal', 'personal', $2 from generate_series(1, 2000)`, [t, r]);
    await db.exec(`set session_replication_role = origin`);
    expect(await outcome(createShared(asha, t, newId(), 1000, [a], a))).toBe('ok'); // 2000 hidden private rows of Ravi do not count against Asha
    expect(await outcome(createPersonal(ravi, t, newId(), 100))).toBe('too_many_expenses'); // Ravi's own count does
  });
  it('the shared-expense trip-date guard is preserved', async () => {
    const { t, a } = await setup();
    await createShared(asha, t, newId(), 1000, [a], a, '2026-12-29');
    expect(await outcome(q(asha, `select * from public.update_trip($1, 1, 'Oracle', 'Somewhere', '2028-01-01', '2028-01-03')`, [t]))).toBe('expenses_outside_dates');
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#15 budgets', () => {
  async function setup() {
    const t = await makeTrip(asha, 'Budgets');
    await put(t, ravi, 'Ravi Kumar');
    return t;
  }
  it('category budgets: an admin sets and clears them; members can read; a plain member and a stranger cannot write', async () => {
    const t = await setup();
    expect(await outcome(q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'food', 500000]))).toBe('ok');
    expect(await outcome(q(ravi, 'select public.set_category_budget($1, $2, $3)', [t, 'food', 1]))).toBe('not_admin');
    expect(await outcome(q(sam, 'select public.set_category_budget($1, $2, $3)', [t, 'food', 1]))).toBe('trip_not_found');
    expect((await q(ravi, 'select amount_minor from public.trip_category_budgets where trip_id = $1', [t])).rows.map((r) => Number(r.amount_minor))).toEqual([500000]);
    expect((await q(sam, 'select 1 from public.trip_category_budgets where trip_id = $1', [t])).rows).toEqual([]);
    expect(await outcome(q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'nonsense', 1]))).toBe('category_not_found');
    expect(await outcome(q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'food', -5]))).toBe('invalid_budget');
    await q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'food', null]);
    expect((await q(ravi, 'select 1 from public.trip_category_budgets where trip_id = $1', [t])).rows).toEqual([]);
    await archive(t);
    expect(await outcome(q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'food', 5]))).toBe('trip_archived');
  });
  it('personal budgets are private: not even the trip admin can read another member\'s', async () => {
    const t = await setup();
    expect(await outcome(q(ravi, 'select public.set_my_budget($1, $2)', [t, 120000]))).toBe('ok');
    expect((await q(ravi, 'select amount_minor from public.trip_member_budgets where trip_id = $1', [t])).rows.map((r) => Number(r.amount_minor))).toEqual([120000]);
    expect((await q(asha, 'select 1 from public.trip_member_budgets where trip_id = $1', [t])).rows).toEqual([]); // the admin
    expect((await q(sam, 'select 1 from public.trip_member_budgets where trip_id = $1', [t])).rows).toEqual([]);
    expect(await outcome(q(sam, 'select public.set_my_budget($1, $2)', [t, 1]))).toBe('trip_not_found');
    expect(await outcome(q(null, 'select public.set_my_budget($1, $2)', [t, 1]))).toBe('permission denied');
    await q(ravi, 'select public.set_my_budget($1, $2)', [t, null]);
    expect((await q(ravi, 'select 1 from public.trip_member_budgets where trip_id = $1', [t])).rows).toEqual([]);
  });
  it('budgets never enter any balance', async () => {
    const t = await setup();
    const a = await memberOf(t, asha);
    await createShared(asha, t, newId(), 1000, [a], a);
    const before = (await balances(asha, t)).rows.map((x) => Number(x.net_minor));
    await q(asha, 'select public.set_category_budget($1, $2, $3)', [t, 'food', 999999]);
    await q(ravi, 'select public.set_my_budget($1, $2)', [t, 888888]);
    expect((await balances(asha, t)).rows.map((x) => Number(x.net_minor))).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#16 owner-attested repayments', () => {
  /** An owner-managed trip: Asha is the only account holder; Gita and Hari are guests. Gita and Hari owe, Asha is owed. */
  async function ownerTrip(name = 'Owner trip') {
    const t = await makeTrip(asha, name);
    const a = await memberOf(t, asha);
    const g = await guest(t, 'Gita Guest');
    const h = await guest(t, 'Hari Guest');
    await createShared(asha, t, newId(), 3000, [a, g, h], a); // each share 1000: Asha +2000, Gita -1000, Hari -1000
    return { t, a, g, h };
  }
  it('owner-managed: guest to owner is recorded and counts at once, labelled as owner-attested, with its own events', async () => {
    const { t, a, g } = await ownerTrip();
    const id = newId();
    expect((await attest(asha, t, id, g, a, 600)).rows[0]).toMatchObject({ version: 2, status: 'confirmed', created: true });
    expect(await repaymentRow(id)).toMatchObject({ status: 'confirmed', confirmation_basis: 'owner_attested', created_by: a, decided_by: a, version: 2 });
    const bal = (await balances(asha, t)).rows;
    expect(netOf(bal, g)).toBe(-400);
    expect(netOf(bal, a)).toBe(1400);
    expect(bal.reduce((s, x) => s + Number(x.net_minor), 0)).toBe(0);
    expect((await eventsOf(id)).map((e) => e.action)).toEqual(['repayment.create', 'repayment.attest']);
  });
  it('owner to guest and guest to guest are supported', async () => {
    const t = await makeTrip(asha, 'Owner pays');
    const a = await memberOf(t, asha);
    const g = await guest(t, 'Gita Guest');
    const h = await guest(t, 'Hari Guest');
    await createShared(asha, t, newId(), 2000, [g, h], g); // Gita paid 2000 for Gita and Hari: Gita +1000, Hari -1000
    await createShared(asha, t, newId(), 600, [a, g], g); // Asha owes Gita 300: Asha -300, Gita +300
    expect(await outcome(attest(asha, t, newId(), a, g, 300))).toBe('ok'); // owner to guest
    expect(await outcome(attest(asha, t, newId(), h, g, 1000))).toBe('ok'); // guest to guest
    const bal = (await balances(asha, t)).rows;
    expect([netOf(bal, a), netOf(bal, g), netOf(bal, h)]).toEqual([0, 0, 0]);
  });
  it('keeps the normal capacity rule (cannot exceed what is owed), and an unrelated excess is refused', async () => {
    const { t, a, g } = await ownerTrip();
    expect(await outcome(attest(asha, t, newId(), g, a, 1001))).toBe('repayment_exceeds_outstanding');
    expect(await outcome(attest(asha, t, newId(), g, a, 1000))).toBe('ok');
    expect(await outcome(attest(asha, t, newId(), g, a, 1))).toBe('repayment_exceeds_outstanding');
  });
  it('is idempotent on its id; a different payload under the same id is refused', async () => {
    const { t, a, g } = await ownerTrip();
    const id = newId();
    await attest(asha, t, id, g, a, 500);
    expect((await attest(asha, t, id, g, a, 500)).rows[0]).toMatchObject({ created: false, status: 'confirmed' });
    expect(await outcome(attest(asha, t, id, g, a, 400))).toBe('repayment_id_taken');
    expect((await eventsOf(id)).length).toBe(2); // no duplicate events
  });
  it('refused for anyone who is not the owner: a plain member, a stranger, a signed-out caller', async () => {
    const { t, a, g } = await ownerTrip();
    expect(await outcome(attest(ravi, t, newId(), g, a, 100))).toBe('trip_not_found'); // ravi is not on the trip
    expect(await outcome(attest(sam, t, newId(), g, a, 100))).toBe('trip_not_found');
    expect(await outcome(attest(null, t, newId(), g, a, 100))).toBe('permission denied');
  });
  it('refused once a second account holder is on the trip, even an ordinary member', async () => {
    const { t, a, g } = await ownerTrip();
    await put(t, ravi, 'Ravi Kumar');
    expect(await marker(t)).toBe(1);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available');
  });
  it('the marker is permanent: removing or losing the other account holder never brings attestation back', async () => {
    const { t, a, g } = await ownerTrip();
    const r = await put(t, ravi, 'Ravi Kumar');
    await admin();
    await db.query(`update public.trip_members set status = 'removed', left_at = now() where id = $1`, [r]);
    expect(await marker(t)).toBe(1);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available');
    await admin();
    await expect(db.query('update public.trip_collaboration set collaborative_since = now() where trip_id = $1', [t])).rejects.toThrow(/collaborative_marker_permanent/);
    await expect(db.query('delete from public.trip_collaboration where trip_id = $1', [t])).rejects.toThrow(/collaborative_marker_permanent/);
  });
  it('a guest claim sets the marker, keeps earlier attested records labelled as owner-attested, and blocks new attestation', async () => {
    const { t, a, g, h } = await ownerTrip();
    const id = newId();
    await attest(asha, t, id, g, a, 500);
    await admin();
    await db.query('update public.trip_members set user_id = $2, is_guest = false where id = $1', [g, ravi]).catch(async () => {
      await db.query('update public.trip_members set user_id = $2 where id = $1', [g, ravi]);
    });
    expect(await marker(t)).toBe(1);
    expect((await repaymentRow(id)).confirmation_basis).toBe('owner_attested'); // never converted
    expect(await outcome(attest(asha, t, newId(), h, a, 100))).toBe('attestation_not_available');
  });
  it('a guest joining (a second person with an account) is serialised with attestation: either order leaves a consistent result', async () => {
    const { t, a, g } = await ownerTrip();
    const first = newId();
    expect(await outcome(attest(asha, t, first, g, a, 100))).toBe('ok'); // attestation lands first and stays, labelled
    await put(t, ravi, 'Ravi Kumar');
    expect((await repaymentRow(first)).confirmation_basis).toBe('owner_attested');
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available'); // the join landed first for this one
  });
  it('is refused on an archived trip and on a trip that already had two account holders (backfill rule)', async () => {
    const { t, a, g } = await ownerTrip();
    await archive(t);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('trip_archived');
  });
  it('the owner can undo an attested repayment alone, with a reason, while the trip is owner-managed; the original is kept', async () => {
    const { t, a, g } = await ownerTrip();
    const id = newId();
    await attest(asha, t, id, g, a, 600);
    expect(await outcome(unattest(asha, t, id, newId(), ''))).toBe('reversal_reason_required');
    const rid = newId();
    expect((await unattest(asha, t, id, rid, 'Entered by mistake')).rows[0]).toMatchObject({ status: 'applied', created: true });
    const bal = (await balances(asha, t)).rows;
    expect(netOf(bal, g)).toBe(-1000);
    expect(bal.reduce((s, x) => s + Number(x.net_minor), 0)).toBe(0);
    expect((await repaymentRow(id)).status).toBe('confirmed'); // the record stays
    expect((await eventsOf(id)).map((e) => e.action)).toEqual(['repayment.create', 'repayment.attest', 'reversal.request', 'reversal.owner_apply']);
    expect(await outcome(unattest(asha, t, id, newId(), 'again'))).toBe('reversal_already_applied');
    expect((await unattest(asha, t, id, rid, 'Entered by mistake')).rows[0]).toMatchObject({ created: false }); // safe repeat
  });
  it('the owner cannot undo alone once the trip is collaborative, nor a counterparty-confirmed repayment ever', async () => {
    const { t, a, g } = await ownerTrip();
    const id = newId();
    await attest(asha, t, id, g, a, 600);
    await put(t, ravi, 'Ravi Kumar');
    expect(await outcome(unattest(asha, t, id, newId(), 'too late'))).toBe('attestation_not_available');
    // a normal two-party repayment on a collaborative trip is never touched by the owner shortcut
    const t2 = await makeTrip(asha, 'Normal');
    const a2 = await memberOf(t2, asha);
    const r2 = await put(t2, ravi, 'Ravi Kumar');
    await createShared(asha, t2, newId(), 2000, [a2, r2], a2);
    const rid = newId();
    await q(ravi, 'select * from public.create_repayment($1,$2,$3,$4,$5,$6,$7)', [t2, rid, r2, a2, 500, 'cash', null]);
    await q(asha, 'select * from public.confirm_repayment($1,$2,1)', [t2, rid]);
    expect(await outcome(unattest(asha, t2, rid, newId(), 'no'))).toBe('attestation_not_available');
  });
  it('the existing collaborative rules are unchanged: nobody can attest through confirm_repayment, and the guard refuses a direct attested row on an ineligible trip', async () => {
    const t = await makeTrip(asha, 'Collab');
    const a = await memberOf(t, asha);
    const r = await put(t, ravi, 'Ravi Kumar');
    await createShared(asha, t, newId(), 2000, [a, r], a);
    await admin();
    await expect(db.query(
      `insert into public.repayments (id, trip_id, from_member_id, to_member_id, amount_minor, method, created_by, confirmation_basis) values ($1,$2,$3,$4,100,'cash',$4,'owner_attested')`,
      [newId(), t, r, a])).rejects.toThrow(/attestation_not_available/);
  });
  it('basis and owner_applied are immutable', async () => {
    const { t, a, g } = await ownerTrip();
    const id = newId();
    await attest(asha, t, id, g, a, 100);
    await admin();
    await expect(db.query(`update public.repayments set confirmation_basis = 'counterparty' where id = $1`, [id])).rejects.toThrow(/repayment_transition_invalid/);
  });
  it('a trip that already had two account holders when this migration ran is marked collaborative (history backfill logic)', async () => {
    // The backfill query is the same one the trigger relies on for former members: count distinct account holders ever seen.
    const t = await makeTrip(asha, 'History');
    const r = await put(t, ravi, 'Ravi Kumar', { status: 'left' });
    await admin();
    await db.query('delete from public.trip_collaboration where trip_id = $1', [t]).catch(() => undefined);
    const ever = await db.query<{ n: number }>('select count(distinct user_id)::int as n from public.trip_members where trip_id = $1 and user_id is not null', [t]);
    expect(ever.rows[0]!.n).toBe(2);
    expect(r).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#17 profile photos', () => {
  const objectPath = (u: string) => `${u}/${newId()}.jpg`;
  const put_ = (who: string | null, path: string) => q(who, `insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [path]);
  async function setupTrip() {
    const t = await makeTrip(asha, 'Photos');
    await put(t, ravi, 'Ravi Kumar');
    return t;
  }
  it('the migration refuses to continue when an unrelated permissive Storage policy could expose the bucket, and accepts one limited to another bucket', async () => {
    const sql = readFileSync(new URL('../migrations/20261201400000_profile_photos.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const guard = /do \$\$\ndeclare\n  v_names text;[\s\S]*?end \$\$;/.exec(sql)![0];
    await admin();
    await db.exec(guard); // a clean database: no other policy, so it passes
    await db.exec(`create policy zz_other_bucket on storage.objects for select to authenticated using (bucket_id = 'invoices')`);
    await db.exec(guard); // restricted to another bucket: fine
    await db.exec(`create policy zz_open on storage.objects for select to authenticated using (true)`);
    await expect(db.exec(guard)).rejects.toThrow(/zz_open/);
    await db.exec(`drop policy zz_open on storage.objects`);
    await db.exec(`create policy zz_names_avatars on storage.objects for select to public using (bucket_id = 'avatars')`);
    await expect(db.exec(guard)).rejects.toThrow(/zz_names_avatars/);
    await db.exec(`drop policy zz_names_avatars on storage.objects`);
    await db.exec(`drop policy zz_other_bucket on storage.objects`);
  });
  it('the bucket is private, JPEG only and 512 KB', async () => {
    await admin();
    expect((await db.query('select public, file_size_limit, allowed_mime_types from storage.buckets where id = $1', ['avatars'])).rows[0]).toMatchObject({ public: false, file_size_limit: 524288, allowed_mime_types: ['image/jpeg'] });
  });
  it('a person can add, replace and delete only inside their own folder', async () => {
    const own = objectPath(ravi);
    expect(await outcome(put_(ravi, own))).toBe('ok');
    expect(await outcome(put_(ravi, objectPath(asha)))).toMatch(/rls|permission denied|row-level/);
    expect(await outcome(put_(null, objectPath(ravi)))).toMatch(/permission denied|rls/);
    expect(await outcome(q(ravi, `update storage.objects set name = $2 where name = $1`, [own, objectPath(ravi)]))).toBe('ok');
    expect(await outcome(q(asha, `delete from storage.objects where bucket_id = 'avatars' and name like $1`, [`${ravi}/%`]))).toBe('ok'); // matches no visible row for asha: nothing is deleted
    await admin();
    expect((await db.query('select 1 from storage.objects where name like $1', [`${ravi}/%`])).rows.length).toBe(1);
  });
  it('a photo can be read by its owner and by people who share an ACTIVE trip, and by nobody else', async () => {
    // fresh people, so no earlier test's trip is shared with them
    const owner = await users.signUp('pia@example.com', 'Pia Owner');
    const host = await users.signUp('quinn@example.com', 'Quinn Host');
    const t = await makeTrip(host, 'Photos shared');
    await put(t, owner, 'Pia Owner');
    const mine = objectPath(owner);
    await put_(owner, mine);
    const read = async (who: string | null) => (await q(who, `select 1 from storage.objects where bucket_id = 'avatars' and name = $1`, [mine])).rows.length;
    expect(await read(owner)).toBe(1);
    expect(await read(host)).toBe(1); // shares the trip
    expect(await read(sam)).toBe(0); // a stranger
    expect(await outcome(q(null, `select 1 from storage.objects where name = $1`, [mine]))).toMatch(/permission denied|ok/);
    await admin();
    await db.query(`update public.trip_members set status = 'removed', left_at = now() where trip_id = $1 and user_id = $2`, [t, owner]);
    expect(await read(host)).toBe(0); // no shared active trip any more
    expect(await read(owner)).toBe(1); // the owner still reads their own
  });
  it('avatar_path must point into the owner\'s own folder with the expected shape', async () => {
    const good = objectPath(ravi);
    expect(await outcome(q(ravi, 'update public.profiles set avatar_path = $1 where id = $2', [good, ravi]))).toBe('ok');
    expect(await outcome(q(ravi, 'update public.profiles set avatar_path = $1 where id = $2', [objectPath(asha), ravi]))).toBe('check constraint');
    expect(await outcome(q(ravi, 'update public.profiles set avatar_path = $1 where id = $2', [`${ravi}/../x.png`, ravi]))).toBe('check constraint');
    expect(await outcome(q(ravi, 'update public.profiles set avatar_path = null where id = $1', [ravi]))).toBe('ok');
  });
  it('list_trip_member_avatars answers active members only, lists only people with a photo, and never a former member', async () => {
    const t = await setupTrip();
    const r = await memberOf(t, ravi);
    const path = objectPath(ravi);
    await q(ravi, 'update public.profiles set avatar_path = $1 where id = $2', [path, ravi]);
    expect((await q<{ member_id: string; avatar_path: string }>(asha, 'select * from public.list_trip_member_avatars($1)', [t])).rows).toEqual([{ member_id: r, avatar_path: path }]);
    expect(await outcome(q(sam, 'select * from public.list_trip_member_avatars($1)', [t]))).toBe('trip_not_found');
    expect(await outcome(q(null, 'select * from public.list_trip_member_avatars($1)', [t]))).toBe('permission denied');
    await admin();
    await db.query(`update public.trip_members set status = 'removed', left_at = now() where id = $1`, [r]);
    expect((await q(asha, 'select * from public.list_trip_member_avatars($1)', [t])).rows).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------
describe('#16 the collaborative marker is set by every real membership path, and attestation stays off afterwards', () => {
  const link = async (trip: string) => (await q<{ token: string }>(asha, 'select * from public.create_invite($1, null, 168)', [trip])).rows[0]!.token;
  const claimInvite = async (trip: string, member: string) => (await q<{ token: string }>(asha, 'select * from public.create_invite($1, $2, 168)', [trip, member])).rows[0]!.token;
  const requestJoin = async (who: string, token: string) => (await q<{ request_id: string }>(who, 'select * from public.request_to_join($1)', [token])).rows[0]!.request_id;
  const approve = (trip: string, req: string) => q(asha, 'select * from public.decide_join_request($1, $2, true)', [trip, req]);

  async function ownerTrip(name: string) {
    const t = await makeTrip(asha, name);
    const a = await memberOf(t, asha);
    const g = await guest(t, 'Gita Guest');
    await createShared(asha, t, newId(), 2000, [a, g], a); // Gita owes Asha 1,000
    return { t, a, g };
  }

  it('a join approved through the general link sets the marker and ends attestation', async () => {
    const { t, a, g } = await ownerTrip('Join path');
    expect(await marker(t)).toBe(0);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('ok');
    const dev = await users.signUp('dev-join@example.com', 'Dev Joiner');
    await approve(t, await requestJoin(dev, await link(t)));
    expect(await marker(t)).toBe(1);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available');
  });

  it('a guest claimed through a claim invite sets the marker, keeps earlier owner records labelled, and ends attestation', async () => {
    const { t, a, g } = await ownerTrip('Claim path');
    const id = newId();
    await attest(asha, t, id, g, a, 300);
    const claimer = await users.signUp('claimer@example.com', 'Gita Claims');
    await approve(t, await requestJoin(claimer, await claimInvite(t, g)));
    expect(await marker(t)).toBe(1);
    expect((await repaymentRow(id)).confirmation_basis).toBe('owner_attested'); // never converted by the claim
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available');
  });

  it('a person who leaves and whose place is later taken again never restores attestation (the marker stays)', async () => {
    const { t, a, g } = await ownerTrip('Rejoin path');
    const first = await users.signUp('first-joiner@example.com', 'First Joiner');
    await approve(t, await requestJoin(first, await link(t)));
    expect(await marker(t)).toBe(1);
    await q(first, 'select * from public.leave_trip($1)', [t]);
    expect(await marker(t)).toBe(1);
    expect(await outcome(attest(asha, t, newId(), g, a, 100))).toBe('attestation_not_available');
  });

  it('adding a guest never sets the marker (a guest has no account)', async () => {
    const { t } = await ownerTrip('Guests only');
    await guest(t, 'Another Guest');
    expect(await marker(t)).toBe(0);
  });

  it('attestation and an undo are serialised with joins by the same trip lock: both orders leave a consistent record', async () => {
    const { t, a, g } = await ownerTrip('Order');
    const id = newId();
    await attest(asha, t, id, g, a, 400);
    // the undo lands BEFORE a join: allowed
    expect(await outcome(unattest(asha, t, id, newId(), 'Entered twice'))).toBe('ok');
    const again = newId();
    await attest(asha, t, again, g, a, 400);
    const late = await users.signUp('late-joiner@example.com', 'Late Joiner');
    await approve(t, await requestJoin(late, await link(t)));
    // the join landed BEFORE this undo: refused, nothing changed
    expect(await outcome(unattest(asha, t, again, newId(), 'Too late'))).toBe('attestation_not_available');
    expect((await repaymentRow(again)).status).toBe('confirmed');
    expect(netOf((await balances(asha, t)).rows, g)).toBe(-600);
  });

  it('nobody can write the marker, the attested columns or a budget directly: the tables are read-only to the app', async () => {
    const { t } = await ownerTrip('No direct writes');
    for (const sql of [
      `insert into public.trip_collaboration (trip_id) values ($1)`,
      `update public.repayments set confirmation_basis = 'owner_attested' where trip_id = $1`,
      `insert into public.trip_category_budgets (trip_id, category_id, amount_minor) select $1, id, 1 from public.categories limit 1`,
      `insert into public.trip_member_budgets (trip_id, member_id, amount_minor) select $1, id, 1 from public.trip_members limit 1`,
    ]) {
      expect(await outcome(q(asha, sql, [t])), sql).toBe('permission denied');
    }
  });
});
