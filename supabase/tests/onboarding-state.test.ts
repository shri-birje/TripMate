import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPABASE_STAND_IN, TestUsers, migrationFiles, newDatabase, readMigration } from './harness';

/** Account-level onboarding state (migration 20261210100000): profiles.onboarding_completed_at and complete_onboarding(). */
const THIS = '20261210100000_onboarding_state.sql';
let db: PGlite;
let users: TestUsers;
let asha: string;
let ravi: string;

const err = async (p: PromiseLike<unknown>) => {
  try { await p; return 'ok'; } catch (e) { return (e as Error).message; }
};
const stamp = async (id: string) => {
  await users.asAdmin();
  return (await db.query<{ t: string | null }>('select onboarding_completed_at as t from public.profiles where id = $1', [id])).rows[0]!.t;
};

beforeAll(async () => {
  db = await newDatabase();
  users = new TestUsers(db);
  asha = await users.signUp('asha@example.com', 'Asha Rao');
  ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
});
afterAll(async () => { await db.close(); });

describe('onboarding state', () => {
  it('existing profiles are backfilled (grandfathered) when the migration runs; later ones start NULL', async () => {
    const old = new PGlite();
    await old.exec(SUPABASE_STAND_IN);
    for (const f of migrationFiles().filter((x) => x < THIS)) await old.exec(readMigration(f));
    await old.query(`insert into auth.users (email, raw_user_meta_data) values ('old@example.com', '{"display_name":"Old Timer"}')`);
    expect((await old.query<{ c: number }>('select count(*)::int as c from public.profiles where onboarding_completed_at is null').catch(() => null))).toBeNull(); // column not there yet
    await old.exec(readMigration(THIS));
    const rows = await old.query<{ t: string | null }>('select onboarding_completed_at as t from public.profiles');
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.t).not.toBeNull();
    await old.query(`insert into auth.users (email, raw_user_meta_data) values ('new@example.com', '{"display_name":"Newcomer"}')`);
    const after = await old.query<{ n: number }>('select count(*)::int as n from public.profiles where onboarding_completed_at is null');
    expect(after.rows[0]!.n).toBe(1);
    await old.close();
  });

  it('a profile created by sign-up starts not completed', async () => {
    expect(await stamp(asha)).toBeNull();
  });

  it('complete_onboarding sets it for the caller only, and is idempotent (the first time is kept)', async () => {
    await users.asUser(asha);
    const first = (await db.query<{ complete_onboarding: string }>('select public.complete_onboarding()')).rows[0]!.complete_onboarding;
    expect(first).toBeTruthy();
    const a = await stamp(asha);
    expect(a).not.toBeNull();
    expect(await stamp(ravi)).toBeNull(); // someone else is untouched
    await users.asUser(asha);
    await db.query('select public.complete_onboarding()');
    expect(await stamp(asha)).toEqual(a);
  });

  it('a signed-in person cannot write it through the table, set it for others, or clear it', async () => {
    await users.asUser(ravi);
    expect(await err(db.query(`update public.profiles set onboarding_completed_at = now() where id = $1`, [ravi]))).toMatch(/permission denied/);
    expect(await err(db.query(`update public.profiles set onboarding_completed_at = null where id = $1`, [asha]))).toMatch(/permission denied/);
    expect(await err(db.query(`update public.profiles set display_name = 'Ravi K' where id = $1`, [ravi]))).toBe('ok'); // the ordinary profile edit still works
    expect(await stamp(ravi)).toBeNull();
  });

  it('anonymous callers cannot run it; a caller without a session is refused', async () => {
    await users.asAnon();
    expect(await err(db.query('select public.complete_onboarding()'))).toMatch(/permission denied/);
    const r = await db.query<{ anon: boolean; auth: boolean; pub: boolean; definer: boolean; path: string | null }>(
      `select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('public', p.oid, 'execute') as pub, p.prosecdef as definer, p.proconfig::text as path
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'complete_onboarding'`);
    expect(r.rows[0]).toMatchObject({ anon: false, auth: true, pub: false, definer: true });
    expect(r.rows[0]!.path).toMatch(/search_path/);
    await users.asAdmin();
    await db.exec(`select set_config('request.jwt.claim.sub', '', false); set role authenticated`);
    expect(await err(db.query('select public.complete_onboarding()'))).toMatch(/not_authenticated/);
  });

  it('it is not an authorization boundary: a person who has not completed it can still use the app (create a trip)', async () => {
    await users.asAdmin();
    const fresh = await users.signUp('fresh@example.com', 'Fresh Face');
    expect(await stamp(fresh)).toBeNull();
    await users.asUser(fresh);
    expect(await err(db.query(`select id from public.create_trip('T', 'Paris', '2026-12-27', '2026-12-30')`))).toBe('ok');
  });
});
