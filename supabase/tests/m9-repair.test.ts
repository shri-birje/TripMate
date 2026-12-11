import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { TestUsers, newDatabase, migrationFiles, readMigration, SUPABASE_STAND_IN } from './harness';

/**
 * Reproduces the live incident: migrations #1-#26 applied, then the runbook's manual undo run through "UNDO #20 step 1" (the #19
 * functions were never restored). Proves the one-off repair script (supabase/repair/M9_REPAIR_AFTER_UNDO.sql, deliberately outside
 * supabase/migrations) restores exactly the intended schema and leaves every surviving row untouched.
 */
const REPAIR = readFileSync(new URL('../repair/M9_REPAIR_AFTER_UNDO.sql', import.meta.url), 'utf8');
const PREFLIGHT = readFileSync(new URL('../repair/M9_REPAIR_PREFLIGHT.sql', import.meta.url), 'utf8');
const VERIFY = readFileSync(new URL('../repair/M9_REPAIR_VERIFY.sql', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/M9_MIGRATION_RUNBOOK.md', import.meta.url), 'utf8');

/** The runbook's own undo text, from "UNDO #26" up to (not including) "UNDO #20 step 2": exactly what was run live. */
function undoThroughStep1(): string {
  const sec = RUNBOOK.split('## 2. Manual undo')[1]!.split('## 3.')[0]!;
  const block = sec.match(/```sql\r?\n([\s\S]*?)```/)![1]!;
  return block.split('-- UNDO #20 step 2')[0]!;
}

const SIGNATURE_QUERIES: Record<string, string> = {
  columns: `select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' order by 1,2`,
  constraints: `select conrelid::regclass::text t, conname, pg_get_constraintdef(oid) d from pg_constraint where connamespace='public'::regnamespace order by 1,2`,
  indexes: `select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by 1,2`,
  triggers: `select tgrelid::regclass::text t, tgname, pg_get_triggerdef(oid) d from pg_trigger where not tgisinternal and tgrelid in (select oid from pg_class where relnamespace='public'::regnamespace) order by 1,2`,
  policies: `select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname='public' order by 1,2`,
  rls: `select relname, relrowsecurity, relforcerowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1`,
  tableAcl: `select relname, relacl::text from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1`,
  columnAcl: `select attrelid::regclass::text t, attname, attacl::text from pg_attribute where attrelid in (select oid from pg_class where relnamespace='public'::regnamespace) and attacl is not null order by 1,2`,
  functions: `select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef, p.proconfig::text, p.proacl::text, md5(pg_get_functiondef(p.oid)) body from pg_proc p where p.pronamespace='public'::regnamespace order by 1,2`,
};
async function signature(db: PGlite) {
  const out: Record<string, unknown[]> = {};
  for (const [k, sql] of Object.entries(SIGNATURE_QUERIES)) out[k] = (await db.query(sql)).rows;
  return out;
}

/** Every row of every table that exists, restricted to the columns the table has right now. */
async function data(db: PGlite, tables: string[], cols: Record<string, string[]>) {
  const out: Record<string, unknown> = {};
  for (const t of tables) {
    const list = cols[t]!.map((c) => `"${c}"`).join(', ');
    out[t] = (await db.query(`select ${list} from public."${t}" order by ${list}`)).rows;
  }
  return out;
}
async function tableColumns(db: PGlite) {
  const rows = (await db.query<{ table_name: string; column_name: string }>(
    `select c.table_name, c.column_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
      where c.table_schema='public' and t.table_type='BASE TABLE' order by 1, c.ordinal_position`)).rows;
  const cols: Record<string, string[]> = {};
  for (const r of rows) (cols[r.table_name] ??= []).push(r.column_name);
  return cols;
}
const q = async (db: PGlite, sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;

async function seed(db: PGlite) {
  const users = new TestUsers(db);
  const asha = await users.signUp('asha@example.com', 'Asha Rao');
  const ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
  await users.asUser(asha);
  const trip = (await db.query<{ id: string }>(
    `select id from public.create_trip('Goa', 'Goa, India', '2026-12-27', '2026-12-30', 'beach', 5000000, 'INR', null, 'Goa, India (address)', 15.3, 74.1)`)).rows[0]!.id;
  const a = (await db.query<{ id: string }>(`select id from public.trip_members where trip_id=$1 and user_id=$2`, [trip, asha])).rows[0]!.id;
  await users.asAdmin();
  const r = (await db.query<{ id: string }>(`insert into public.trip_members (trip_id, user_id, display_name, role) values ($1,$2,'Ravi','member') returning id`, [trip, ravi])).rows[0]!.id;
  await users.asUser(asha);
  await db.query(`select * from public.create_expense($1::uuid, gen_random_uuid(), 'Dinner', 50000::bigint, '2026-12-28'::date, 'food', null, 'exact', $2::uuid[], $3::jsonb, $4::jsonb)`,
    [trip, [r], JSON.stringify([{ member_id: a, paid_minor: 50000 }]), JSON.stringify([{ member_id: r, value: 50000 }])]);
  await users.asUser(ravi);
  const rid = (await db.query<{ id: string }>(`select gen_random_uuid() id`)).rows[0]!.id;
  await db.query(`select * from public.create_repayment($1, $2, $3, $4, 20000, 'cash', null)`, [trip, rid, r, a]);
  await users.asUser(asha);
  await db.query(`select * from public.confirm_repayment($1, $2, 1)`, [trip, rid]);
  await db.query(`select * from public.complete_onboarding()`);
  await users.asAdmin();
  await db.query(`update public.profiles set display_name = 'Asha R.' where id = $1`, [asha]);
  return { asha, ravi, trip };
}

describe('M9 repair after the accidental undo', () => {
  it('reproduces the live incident, repairs it, and leaves surviving data untouched', async () => {
    const db = await newDatabase();
    const { trip, asha } = await seed(db);

    // Intended schema, from a clean install of #1-#26.
    const intended = await signature(await newDatabase());

    // The incident.
    await db.exec(undoThroughStep1());

    // It matches the three live read-only results.
    expect((await q(db, `select to_regclass('public.trips') is not null t, to_regclass('public.expenses') is not null e, to_regclass('public.repayments') is not null r,
      to_regclass('public.trip_activities') is null a, to_regclass('public.personal_packing_items') is null pp, to_regclass('public.shared_packing_items') is null sp,
      to_regclass('public.trip_tasks') is null tt, to_regclass('public.trip_polls') is null p, to_regclass('public.trip_poll_options') is null po, to_regclass('public.trip_poll_votes') is null pv`))[0])
      .toEqual({ t: true, e: true, r: true, a: true, pp: true, sp: true, tt: true, p: true, po: true, pv: true });
    expect(await q(db, `select 1 from information_schema.columns where table_schema='public' and (table_name, column_name) in (('trips','destination_address'),('trips','destination_lat'),('trips','destination_lng'),('profiles','onboarding_completed_at'))`)).toHaveLength(0);
    expect(await q(db, `select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('create_trip','update_trip','complete_onboarding','plan_context','get_trip_plan_summary')`)).toHaveLength(0);

    // Surviving data, before the repair.
    const cols = await tableColumns(db);
    const survivors = Object.keys(cols);
    const before = await data(db, survivors, cols);
    expect((before.trips as unknown[]).length).toBe(1);
    expect((before.expenses as unknown[]).length).toBe(1);
    expect((before.repayments as unknown[]).length).toBe(1);

    // Preflight says READY on the damaged state,.
    const pre = await q(db, PREFLIGHT);
    expect(pre.filter((r) => r.ok === false)).toEqual([]);
    expect(pre.at(-1)!.check_name).toMatch(/^READY/);

    // The repair.
    await db.exec(REPAIR);
    const post = await q(db, VERIFY);
    expect(post.filter((r) => r.ok === false)).toEqual([]);
    expect(post.at(-2)!.check_name).toBe('ALL GOOD');
    expect((await q(db, PREFLIGHT)).at(-1)!.check_name).toMatch(/^NOT READY/);

    // Schema equals the intended M9 schema, byte for byte (columns, constraints, indexes, triggers, policies, RLS, grants, function bodies and security).
    const repaired = await signature(db);
    for (const k of Object.keys(intended)) expect(repaired[k], k).toEqual(intended[k]);

    // Every surviving row is unchanged.
    // (One honest exception: migration #21's grandfathering UPDATE fires profiles' updated_at trigger, so that single timestamp moves.)
    const after = await data(db, survivors, cols);
    const unstamp = (d: Record<string, unknown>) => ({ ...d, profiles: (d.profiles as Record<string, unknown>[]).map(({ updated_at: _u, ...r }) => r) });
    expect(unstamp(after)).toEqual(unstamp(before));

    // What the undo destroyed stays destroyed: the destination place columns exist again but are empty. Existing profiles are grandfathered
    // by migration #21 (stamped as having finished onboarding), so nobody sees the introduction again; the original completion times are not recoverable.
    expect(await q(db, `select destination_address, destination_lat, destination_lng from public.trips where id='${trip}'`)).toEqual([{ destination_address: null, destination_lat: null, destination_lng: null }]);
    expect((await q(db, `select onboarding_completed_at is not null s from public.profiles where id='${asha}'`))[0]).toEqual({ s: true });
    expect(await q(db, `select count(*)::int n from public.trip_activities`)).toEqual([{ n: 0 }]);

    // The restored functions work for an ordinary signed-in user.
    const users = new TestUsers(db);
    await users.asUser(asha);
    const created = await db.query<{ id: string }>(`select id from public.create_trip('After', 'Rome', '2027-01-01', '2027-01-03', null, null, 'EUR', null, 'Rome, Italy', 41.9, 12.5)`);
    expect(created.rows).toHaveLength(1);
    await users.asAdmin();
  }, 120_000);

  it('refuses to run twice, or on a healthy database, and changes nothing', async () => {
    const healthy = await newDatabase();
    await expect(healthy.exec(REPAIR)).rejects.toThrow(/REPAIR ABORTED/);

    const db = await newDatabase();
    await db.exec(undoThroughStep1());
    await db.exec(REPAIR);
    await expect(db.exec(REPAIR)).rejects.toThrow(/REPAIR ABORTED/);
  }, 120_000);

  it('refuses when the financial tables are missing', async () => {
    const db = await newDatabase();
    await db.exec(undoThroughStep1());
    await db.exec('drop table public.repayments cascade');
    await expect(db.exec(REPAIR)).rejects.toThrow(/REPAIR ABORTED/);
  }, 120_000);

  it('is all-or-nothing: a failure part-way (after #19 and #20 have run) leaves the database as it was', async () => {
    const db = await newDatabase();
    await db.exec(undoThroughStep1());
    // an unexpected leftover that only collides late in the script
    const late = (await q(await newDatabase(), `select indexname from pg_indexes where schemaname='public' and tablename='trip_polls' and indexname = 'trip_polls_trip_idx' limit 1`))[0]!.indexname as string;
    await db.exec(`create index "${late}" on public.trips (name)`);
    const beforeSig = await signature(db);
    await expect(db.exec(REPAIR)).rejects.toThrow();
    await db.exec('rollback'); // what the SQL editor does when a script errors
    expect(await signature(db)).toEqual(beforeSig);
    expect(await q(db, `select 1 from pg_proc where proname = 'create_trip'`)).toHaveLength(0);
  }, 120_000);

  it('lives outside the migrations folder', () => {
    expect(migrationFiles().some((f) => f.includes('REPAIR'))).toBe(false);
    expect(typeof readMigration).toBe('function');
    expect(SUPABASE_STAND_IN.length).toBeGreaterThan(0);
  });
});
