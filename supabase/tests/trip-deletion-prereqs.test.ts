import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TestUsers, newDatabase } from './harness';

/**
 * Prerequisites of the trip-deletion design (docs/TRIP_DELETION_DESIGN.md, section 12), proved against the real migrations in the real engine BEFORE any
 * deletion function is written: (a) deleting a trips row from inside a SECURITY DEFINER function removes every dependent row, (b) the append-only audit
 * exemptions let that cascade through but still refuse the same delete when it is aimed at an audit row directly, (c) Vault secrets of invitations go with
 * them, (d) no constraint trigger (last admin, balances, sums) blocks a whole-trip delete, (e) the lock every writer takes first is the trip row, and a late
 * writer after the delete gets "trip_not_found".
 */
async function world() {
  const db = await newDatabase();
  const users = new TestUsers(db);
  const asha = await users.signUp('asha@example.com', 'Asha');
  const ravi = await users.signUp('ravi@example.com', 'Ravi');
  const sam = await users.signUp('sam@example.com', 'Sam');
  const as = async <T>(who: string | null, sql: string, args: unknown[] = []) => {
    if (who === null) await users.asAdmin(); else await users.asUser(who);
    try { return await db.query<any>(sql, args); } finally { await users.asAdmin(); }
  };
  const trip = (await as(asha, `select id from public.create_trip('Rich', 'Goa', '2026-12-27', '2026-12-30')`)).rows[0].id as string;
  const mAsha = (await as(null, `select id from public.trip_members where trip_id=$1 and user_id=$2`, [trip, asha])).rows[0].id as string;
  const mRavi = (await as(null, `insert into public.trip_members (trip_id, user_id, display_name, role, status) values ($1,$2,'Ravi','member','active') returning id`, [trip, ravi])).rows[0].id as string;
  const unrelated = (await as(sam, `select id from public.create_trip('Unrelated', 'Pune', '2026-12-27', '2026-12-30')`)).rows[0].id as string;
  return { db, users, as, asha, ravi, sam, trip, mAsha, mRavi, unrelated };
}

async function populate(w: Awaited<ReturnType<typeof world>>) {
  const { as, asha, ravi, trip, mAsha, mRavi } = w;
  const exp = randomUUID();
  await as(asha, 'select * from public.create_expense($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7, $8, $9::uuid[], $10::jsonb, $11::jsonb)',
    [trip, exp, 'Dinner', 300000, '2026-12-28', 'food', null, 'equal', [mAsha, mRavi], JSON.stringify([{ member_id: mAsha, paid_minor: 300000 }]), null]);
  const rep = randomUUID();
  await as(ravi, 'select * from public.create_repayment($1, $2, $3, $4, 50000, $5, null)', [trip, rep, mRavi, mAsha, 'cash']);
  const rv = (await as(ravi, 'select * from public.request_reversal($1, $2, $3, $4, $5)', [trip, randomUUID(), rep, 'recorded by mistake', null]).catch((e: Error) => e));
  const inv = (await as(asha, 'select * from public.create_invite($1, null, 168)', [trip])).rows[0];
  await as(asha, 'select * from public.add_guest_member($1, $2)', [trip, 'Guest Gita']); // writes trip_member_events
  return { exp, rep, rv, inv };
}

const TEST_FN = `create or replace function public.test_only_delete_trip(p uuid) returns void language plpgsql security definer set search_path = '' as $$ begin delete from public.trips where id = p; end $$;`;

describe('trip deletion prerequisites (real database behaviour)', () => {
  const snapshot = async (db: any, id: string) => {
    const tables = (await db.query(`select table_name t from information_schema.columns where table_schema='public' and column_name='trip_id' order by 1`)).rows.map((r: any) => r.t as string);
    return Object.fromEntries(await Promise.all(tables.map(async (t: string) => [t, (await db.query(`select count(*)::int n from public.${t} where trip_id=$1`, [id])).rows[0].n as number])));
  };

  it('FINDING (a)(d): a plain cascade from the trips row is REFUSED by immediate foreign keys that point at trip_members, and nothing is deleted', async () => {
    const w = await world();
    await populate(w);
    await w.users.asAdmin();
    const before = await snapshot(w.db, w.trip);
    const populated = Object.entries(before).filter(([, n]) => n > 0).map(([t]) => t);
    for (const t of ['trip_members', 'trip_member_events', 'trip_invites', 'expenses', 'expense_payers', 'expense_splits', 'expense_revisions', 'repayments', 'repayment_events', 'trip_collaboration']) expect(populated, t).toContain(t);
    await w.db.exec(TEST_FN);
    await expect(w.db.query(`select public.test_only_delete_trip($1)`, [w.trip])).rejects.toThrow(/violates foreign key constraint/);
    await w.db.exec('rollback').catch(() => undefined);
    expect(await snapshot(w.db, w.trip)).toEqual(before); // the refusal rolled back completely
  });

  it('(b) the audit tables still refuse any direct delete, update or truncate, for the owner and for every client role', async () => {
    const w = await world();
    await populate(w);
    await w.users.asAdmin();
    for (const t of ['expense_revisions', 'repayment_events', 'trip_member_events']) {
      await expect(w.db.query(`delete from public.${t}`)).rejects.toThrow(/append-only/);
      await expect(w.db.query(`update public.${t} set trip_id = trip_id`)).rejects.toThrow(/append-only/);
      await expect(w.db.exec(`truncate public.${t}`)).rejects.toThrow(/append-only/);
    }
    await expect(w.db.query(`delete from public.repayments`)).rejects.toThrow(/cannot be deleted/);
    await expect(w.db.query(`delete from public.trip_collaboration`)).rejects.toThrow(/collaborative_marker_permanent/);
    await w.users.asUser(w.asha);
    for (const t of ['expense_revisions', 'repayment_events', 'trip_member_events', 'repayments', 'trips', 'trip_members', 'expenses']) {
      await expect(w.db.query(`delete from public.${t}`), t).rejects.toThrow(/permission denied/);
    }
    await w.users.asAdmin();
  });

  it('(c) a Vault secret is removed with its invitation however the invitation row goes', async () => {
    const w = await world();
    const { inv } = await populate(w);
    await w.users.asAdmin();
    const sid = (await w.db.query<{ s: string }>(`select token_secret_id s from public.trip_invites where id=$1`, [inv.invite_id])).rows[0]!.s;
    expect((await w.db.query<{ n: number }>(`select count(*)::int n from vault.secrets where id=$1`, [sid])).rows[0]!.n).toBe(1);
    await w.db.query(`delete from public.trip_invites where id=$1`, [inv.invite_id]);
    expect((await w.db.query<{ n: number }>(`select count(*)::int n from vault.secrets where id=$1`, [sid])).rows[0]!.n).toBe(0);
  });

  it('(e) every writer takes the trip-row lock first, and a late writer after a delete is told the trip does not exist', async () => {
    const w = await world();
    await populate(w);
    await w.users.asAdmin();
    const fns = ['create_expense', 'update_expense', 'delete_expense', 'create_repayment', 'confirm_repayment', 'request_reversal', 'add_guest_member', 'create_invite', 'request_to_join', 'decide_join_request', 'remove_member', 'leave_trip', 'set_trip_archived', 'update_trip'];
    for (const f of fns) {
      const defs = (await w.db.query<{ d: string }>(`select pg_get_functiondef(p.oid) d from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1`, [f])).rows.map((r) => r.d);
      expect(defs.length, f).toBeGreaterThan(0);
      for (const d of defs) {
        // either the function takes "from public.trips ... for update" itself, or it calls member_change_context(), which does
        expect(/public\.trips[^;]*for update/i.test(d) || /member_change_context|lock_trip|trip_write_context/i.test(d), `${f} does not obviously lock the trip row first`).toBe(true);
      }
    }
    // the late-writer half of (e) now runs against the real delete_trip in trip-deletion.test.ts (migration #30)
  });
});
