import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestUsers, newDatabase } from './harness';

/** Destination place data (migration 20261209100000): address + coordinates on trips, create_trip / update_trip. */
let db: PGlite;
let users: TestUsers;
let asha: string;
let ravi: string;

const err = async (p: PromiseLike<unknown>) => {
  try { await p; return 'ok'; } catch (e) { return (e as Error).message; }
};
type Place = { destination_address: string | null; destination_lat: number | null; destination_lng: number | null; version: number };
const COLS = 'destination_address, destination_lat, destination_lng, version';

async function mkTrip(place?: { addr: string | null; lat: number | null; lng: number | null }) {
  await users.asUser(asha);
  const r = place
    ? await db.query<{ id: string }>(`select id from public.create_trip(p_name => 'T', p_destination => 'Paris', p_start_date => '2026-12-27', p_end_date => '2026-12-30', p_destination_address => $1, p_destination_lat => $2, p_destination_lng => $3)`, [place.addr, place.lat, place.lng])
    : await db.query<{ id: string }>(`select id from public.create_trip('T', 'Paris', '2026-12-27', '2026-12-30')`);
  return r.rows[0]!.id;
}
const upd = (trip: string, version: number, place?: { addr: string | null; lat: number | null; lng: number | null }) =>
  place
    ? db.query<Place>(`select ${COLS} from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'T', p_destination => 'Paris', p_start_date => '2026-12-27', p_end_date => '2026-12-30', p_destination_address => $3, p_destination_lat => $4, p_destination_lng => $5, p_destination_place_set => true)`, [trip, version, place.addr, place.lat, place.lng])
    : db.query<Place>(`select ${COLS} from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'T', p_destination => 'Paris', p_start_date => '2026-12-27', p_end_date => '2026-12-30')`, [trip, version]);

beforeAll(async () => {
  db = await newDatabase();
  users = new TestUsers(db);
  asha = await users.signUp('asha@example.com', 'Asha Rao');
  ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
});
afterAll(async () => { await db.close(); });

const PARIS = { addr: 'Paris, Ile-de-France, France', lat: 48.8566, lng: 2.3522 };

describe('trip destination place', () => {
  it('create without place data leaves it null; with place data stores it', async () => {
    const a = await mkTrip();
    const b = await mkTrip(PARIS);
    const get = async (id: string) => (await db.query<Place>(`select ${COLS} from public.trips where id = $1`, [id])).rows[0]!;
    expect(await get(a)).toMatchObject({ destination_address: null, destination_lat: null, destination_lng: null });
    expect(await get(b)).toMatchObject({ destination_address: PARIS.addr, destination_lat: PARIS.lat, destination_lng: PARIS.lng });
  });

  it('update: no place args keeps it; set, no-op set (version kept) and clear work', async () => {
    const t = await mkTrip(PARIS);
    await users.asUser(asha);
    expect((await upd(t, 1)).rows[0]).toMatchObject({ destination_lat: PARIS.lat, version: 1 });
    expect((await upd(t, 1, PARIS)).rows[0]).toMatchObject({ version: 1 });
    const moved = (await upd(t, 1, { addr: 'Lyon, France', lat: 45.76, lng: 4.83 })).rows[0]!;
    expect(moved).toMatchObject({ destination_address: 'Lyon, France', destination_lat: 45.76, destination_lng: 4.83, version: 2 });
    const cleared = (await upd(t, 2, { addr: null, lat: null, lng: null })).rows[0]!;
    expect(cleared).toEqual({ destination_address: null, destination_lat: null, destination_lng: null, version: 3 });
  });

  it('an update that renames the destination without sending place data drops the stale place (older clients)', async () => {
    const t = await mkTrip(PARIS);
    await users.asUser(asha);
    const r = await db.query<Place>(`select ${COLS} from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'T', p_destination => 'Lyon', p_start_date => '2026-12-27', p_end_date => '2026-12-30')`, [t, 1]);
    expect(r.rows[0]).toMatchObject({ destination_address: null, destination_lat: null, destination_lng: null, version: 2 });
  });

  it('refuses out-of-range coordinates, over-long addresses and half pairs', async () => {
    expect(await err(mkTrip({ addr: 'x', lat: 91, lng: 0 }))).toMatch(/trips_destination_lat_range/);
    expect(await err(mkTrip({ addr: 'x', lat: -91, lng: 0 }))).toMatch(/trips_destination_lat_range/);
    expect(await err(mkTrip({ addr: 'x', lat: 0, lng: 181 }))).toMatch(/trips_destination_lng_range/);
    expect(await err(mkTrip({ addr: 'x', lat: 0, lng: -181 }))).toMatch(/trips_destination_lng_range/);
    expect(await err(mkTrip({ addr: 'a'.repeat(301), lat: 0, lng: 0 }))).toMatch(/trips_destination_address_length/);
    expect(await err(mkTrip({ addr: 'a'.repeat(300), lat: 90, lng: -180 }))).toBe('ok');
    expect(await err(mkTrip({ addr: 'x', lat: 10, lng: null }))).toMatch(/trips_destination_coords_pair/);
    expect(await err(mkTrip({ addr: 'x', lat: null, lng: 10 }))).toMatch(/trips_destination_coords_pair/);
    const t = await mkTrip();
    await users.asUser(asha);
    expect(await err(upd(t, 1, { addr: 'x', lat: 10, lng: null }))).toMatch(/trips_destination_coords_pair/);
    expect((await upd(t, 1)).rows[0]).toMatchObject({ destination_lat: null, version: 1 });
  });

  it('a non-admin cannot change it; a stale version still conflicts', async () => {
    const t = await mkTrip(PARIS);
    await users.asAdmin();
    await db.query(`insert into public.trip_members (trip_id, user_id, display_name, role) values ($1, $2, 'Ravi Kumar', 'member')`, [t, ravi]);
    await users.asUser(ravi);
    expect(await err(upd(t, 1, { addr: null, lat: null, lng: null }))).toMatch(/not_admin/);
    expect(await err(db.query(`update public.trips set destination_lat = 1, destination_lng = 1 where id = $1`, [t]))).toMatch(/permission denied|ok/);
    await users.asUser(asha);
    expect(await err(upd(t, 9, { addr: null, lat: null, lng: null }))).toMatch(/version_conflict/);
    expect((await upd(t, 1)).rows[0]).toMatchObject({ destination_lat: PARIS.lat });
  });

  it('anon cannot execute the new signatures; authenticated can', async () => {
    const r = await db.query<{ fn: string; anon: boolean; auth: boolean; pub: boolean }>(
      `select p.proname as fn, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
              has_function_privilege('public', p.oid, 'execute') as pub
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('create_trip', 'update_trip')`);
    expect(r.rows).toHaveLength(2);
    for (const row of r.rows) expect(row).toMatchObject({ anon: false, auth: true, pub: false });
  });
});
