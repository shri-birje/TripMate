import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestUsers, newDatabase } from './harness';

/** Trip cover selection (migration 20261203100000): trips.cover_key, the catalogue, create_trip / update_trip p_cover_key. */
let db: PGlite;
let users: TestUsers;
let asha: string;
let ravi: string;
let sam: string;

const slugs: string[] = (JSON.parse(readFileSync(resolve(__dirname, '../../apps/app/assets/photos/credits.json'), 'utf8')) as { slug: string }[]).map((x) => x.slug);
const err = async (p: PromiseLike<unknown>) => {
  try { await p; return 'ok'; } catch (e) { return (e as Error).message; }
};

async function mkTrip(cover?: string | null) {
  await users.asUser(asha);
  const r = cover === undefined
    ? await db.query<{ id: string }>(`select id from public.create_trip('T', 'D', '2026-12-27', '2026-12-30')`)
    : await db.query<{ id: string }>(`select id from public.create_trip(p_name => 'T', p_destination => 'D', p_start_date => '2026-12-27', p_end_date => '2026-12-30', p_cover_key => $1)`, [cover]);
  return r.rows[0]!.id;
}
const upd = (trip: string, version: number, cover?: { key: string | null }) =>
  cover
    ? db.query<{ cover_key: string | null; version: number }>(
        `select cover_key, version from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'T', p_destination => 'D', p_start_date => '2026-12-27', p_end_date => '2026-12-30', p_cover_key => $3, p_cover_set => true)`,
        [trip, version, cover.key])
    : db.query<{ cover_key: string | null; version: number }>(
        `select cover_key, version from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'T', p_destination => 'D', p_start_date => '2026-12-27', p_end_date => '2026-12-30')`,
        [trip, version]);

beforeAll(async () => {
  db = await newDatabase();
  users = new TestUsers(db);
  asha = await users.signUp('asha@example.com', 'Asha Rao');
  ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
  sam = await users.signUp('sam@example.com', 'Stranger Sam');
});
afterAll(async () => { await db.close(); });

describe('trip cover', () => {
  it('catalogue holds exactly the credits.json slugs and is read-only to signed-in users', async () => {
    await users.asUser(asha);
    const rows = (await db.query<{ key: string }>(`select key from public.trip_cover_catalogue order by key`)).rows.map((r) => r.key);
    expect(rows).toEqual([...slugs].sort());
    expect(slugs).toHaveLength(39);
    expect(await err(db.query(`insert into public.trip_cover_catalogue (key) values ('x-1')`))).toMatch(/permission denied/);
    expect(await err(db.query(`delete from public.trip_cover_catalogue`))).toMatch(/permission denied/);
  });

  it('create without a cover is automatic (null); with a cover stores it', async () => {
    const a = await mkTrip();
    const b = await mkTrip('beach-1');
    const c = await mkTrip(null);
    const get = async (id: string) => (await db.query<{ cover_key: string | null }>(`select cover_key from public.trips where id = $1`, [id])).rows[0]!.cover_key;
    expect(await get(a)).toBeNull();
    expect(await get(b)).toBe('beach-1');
    expect(await get(c)).toBeNull();
  });

  it('create with an unknown key is rejected with invalid_cover', async () => {
    await users.asUser(asha);
    expect(await err(mkTrip('nope-1'))).toMatch(/invalid_cover/);
  });

  it('update: unchanged (no cover args) keeps the cover; set, change, clear work; no-op set keeps the version', async () => {
    const t = await mkTrip('beach-1');
    await users.asUser(asha);
    const keep = (await upd(t, 1)).rows[0]!;
    expect(keep).toEqual({ cover_key: 'beach-1', version: 1 });
    const same = (await upd(t, 1, { key: 'beach-1' })).rows[0]!;
    expect(same).toEqual({ cover_key: 'beach-1', version: 1 });
    const changed = (await upd(t, 1, { key: slugs[slugs.length - 1]! })).rows[0]!;
    expect(changed).toEqual({ cover_key: slugs[slugs.length - 1], version: 2 });
    const cleared = (await upd(t, 2, { key: null })).rows[0]!;
    expect(cleared).toEqual({ cover_key: null, version: 3 });
    const set = (await upd(t, 3, { key: 'beach-1' })).rows[0]!;
    expect(set).toEqual({ cover_key: 'beach-1', version: 4 });
  });

  it('update with an unknown key is rejected and changes nothing', async () => {
    const t = await mkTrip();
    await users.asUser(asha);
    expect(await err(upd(t, 1, { key: 'nope-1' }))).toMatch(/invalid_cover/);
    expect((await upd(t, 1)).rows[0]).toEqual({ cover_key: null, version: 1 });
  });

  it('non-admins, strangers and archived trips are rejected as before; a stale version conflicts', async () => {
    const t = await mkTrip();
    await users.asAdmin();
    await db.query(`insert into public.trip_members (trip_id, user_id, display_name, role) values ($1, $2, 'Ravi Kumar', 'member')`, [t, ravi]);
    await users.asUser(ravi);
    expect(await err(upd(t, 1, { key: 'beach-1' }))).toMatch(/not_admin/);
    await users.asUser(sam);
    expect(await err(upd(t, 1, { key: 'beach-1' }))).toMatch(/trip_not_found/);
    await users.asUser(asha);
    expect(await err(upd(t, 5, { key: 'beach-1' }))).toMatch(/version_conflict/);
    await db.query(`select * from public.set_trip_archived($1, true, 1)`, [t]);
    expect(await err(upd(t, 2, { key: 'beach-1' }))).toMatch(/trip_archived/);
  });

  it('exactly one create_trip and one update_trip overload, with the documented signatures', async () => {
    const r = await db.query<{ proname: string; args: string }>(
      `select p.proname, pg_get_function_identity_arguments(p.oid) as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('create_trip', 'update_trip') order by 1`);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]!.args).toMatch(/p_cover_key text, p_destination_address text, p_destination_lat double precision, p_destination_lng double precision$/);
    expect(r.rows[1]!.args).toMatch(/p_cover_set boolean, p_destination_address text, p_destination_lat double precision, p_destination_lng double precision, p_destination_place_set boolean$/);
  });
});
