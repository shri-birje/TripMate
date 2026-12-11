import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PlanWorld, outcome, plan } from './plan-fixture';

let w: PlanWorld;
beforeAll(async () => { w = await plan(); });
afterAll(async () => { await w.db.close(); });

const add = (t: string, title: string, date = '2026-12-28', extra: Record<string, unknown> = {}) =>
  w.db.query<any>(
    `select * from public.add_activity(p_trip_id => $1, p_title => $2, p_activity_date => $3, p_start_time => $4, p_end_time => $5, p_location => $6, p_lat => $7, p_lng => $8, p_estimated_cost_minor => $9)`,
    [t, title, date, extra.start ?? null, extra.end ?? null, extra.loc ?? null, extra.lat ?? null, extra.lng ?? null, extra.cost ?? null]);

describe('itinerary', () => {
  it('add: happy path, trimming, ordering appended per day, defaults', async () => {
    await w.users.asUser(w.ravi);
    const a = (await add(w.trip, '  Beach walk  ', '2026-12-28', { start: '09:00', end: '10:30', cost: 50000 })).rows[0];
    const b = (await add(w.trip, 'Dinner', '2026-12-28')).rows[0];
    const c = (await add(w.trip, 'Fort', '2026-12-29')).rows[0];
    expect(a).toMatchObject({ title: 'Beach walk', sort_order: 0, version: 1, completed: false, start_time: '09:00:00', estimated_cost_minor: 50000 });
    expect([b.sort_order, c.sort_order]).toEqual([1, 0]);
    expect(a.created_by).toBe(w.ravi);
  });
  it('validation', async () => {
    await w.users.asUser(w.kim);
    expect(await outcome(add(w.trip, ''))).toMatch(/title_length/);
    expect(await outcome(add(w.trip, 'x'.repeat(121)))).toMatch(/title_length/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { start: '10:00', end: '09:00' }))).toMatch(/time_order/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { start: '10:00', end: '10:00' }))).toBe('ok');
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { lat: 10 }))).toMatch(/coords_pair/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { lat: 91, lng: 0 }))).toMatch(/lat_range/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { lat: 10, lng: 181 }))).toMatch(/lng_range/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { cost: -1 }))).toMatch(/cost_range/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { cost: 1000000000001 }))).toMatch(/cost_range/);
    expect(await outcome(add(w.trip, 'T', '2026-12-28', { loc: 'x'.repeat(201) }))).toMatch(/location_length/);
    expect(await outcome(w.db.query(`select * from public.add_activity($1, 'T', null)`, [w.trip]))).toMatch(/invalid_request/);
  });
  it('dates outside the trip window are allowed and trip date changes never remove activities', async () => {
    await w.users.asUser(w.asha);
    const out = (await add(w.trip, 'Early', '2026-11-01')).rows[0];
    expect(out.activity_date).toBeTruthy();
    const before = (await w.db.query(`select count(*)::int n from public.trip_activities where trip_id=$1`, [w.trip])).rows[0] as any;
    const v = (await w.db.query<any>(`select version from public.trips where id=$1`, [w.trip])).rows[0].version;
    await w.db.query(`select * from public.update_trip(p_trip_id => $1, p_expected_version => $2, p_name => 'Main', p_destination => 'Goa', p_start_date => '2027-02-01', p_end_date => '2027-02-03')`, [w.trip, v]);
    const after = (await w.db.query(`select count(*)::int n from public.trip_activities where trip_id=$1`, [w.trip])).rows[0] as any;
    expect(after.n).toBe(before.n);
    expect((await w.db.query(`select * from public.trip_activities where trip_id=$1`, [w.trip])).rows.length).toBe(before.n);
  });
  it('update: version guard, move to another day appends, no-change fields', async () => {
    await w.users.asUser(w.kim);
    const a = (await add(w.trip, 'Upd', '2026-12-30')).rows[0];
    const call = (v: number, date: string) => w.db.query<any>(`select * from public.update_activity($1,$2,$3,'Renamed',$4,null,null,'Loc')`, [w.trip, a.id, v, date]);
    const u = (await call(1, '2026-12-30')).rows[0];
    expect(u).toMatchObject({ title: 'Renamed', version: 2, location: 'Loc', sort_order: a.sort_order });
    expect(await outcome(call(1, '2026-12-30'))).toMatch(/version_conflict/);
    const moved = (await call(2, '2026-12-29')).rows[0];
    const peers = (await w.db.query<any>(`select max(sort_order) m from public.trip_activities where trip_id=$1 and activity_date='2026-12-29' and id<>$2`, [w.trip, a.id])).rows[0].m;
    expect(moved.sort_order).toBe(peers + 1);
    expect(await outcome(w.db.query(`select * from public.update_activity($1,$2,3,'',$3)`, [w.trip, a.id, '2026-12-29']))).toMatch(/title_length/);
  });
  it('complete toggles and is idempotent', async () => {
    await w.users.asUser(w.ravi);
    const a = (await add(w.trip, 'Done?')).rows[0];
    const r1 = (await w.db.query<any>(`select * from public.set_activity_completed($1,$2,true)`, [w.trip, a.id])).rows[0];
    const r2 = (await w.db.query<any>(`select * from public.set_activity_completed($1,$2,true)`, [w.trip, a.id])).rows[0];
    expect([r1.completed, r1.version, r2.version]).toEqual([true, 2, 2]);
    const r3 = (await w.db.query<any>(`select * from public.set_activity_completed($1,$2,false)`, [w.trip, a.id])).rows[0];
    expect(r3.completed).toBe(false);
  });
  it('reorder: full list required, guards, persists', async () => {
    await w.users.asUser(w.kim);
    const day = '2026-12-31';
    const ids = [(await add(w.trip, 'A', day)).rows[0].id, (await add(w.trip, 'B', day)).rows[0].id, (await add(w.trip, 'C', day)).rows[0].id];
    const rev = [...ids].reverse();
    const r = (await w.db.query<any>(`select * from public.reorder_activities($1,$2,$3)`, [w.trip, day, rev])).rows;
    expect(r.map((x) => x.id)).toEqual(rev);
    expect(await outcome(w.db.query(`select * from public.reorder_activities($1,$2,$3)`, [w.trip, day, ids.slice(1)]))).toMatch(/reorder_mismatch/);
    expect(await outcome(w.db.query(`select * from public.reorder_activities($1,$2,$3)`, [w.trip, day, [ids[0], ids[0], ids[1]]]))).toMatch(/reorder_mismatch/);
    const foreign = (await w.db.query<any>(`select id from public.trip_activities where trip_id=$1 and activity_date<>$2 limit 1`, [w.trip, day])).rows[0].id;
    expect(await outcome(w.db.query(`select * from public.reorder_activities($1,$2,$3)`, [w.trip, day, [ids[0], ids[1], foreign]]))).toMatch(/reorder_mismatch/);
    expect(await outcome(w.db.query(`select * from public.reorder_activities($1,$2,$3)`, [w.trip, day, null]))).toMatch(/invalid_request/);
  });
  it('delete: creator or admin only', async () => {
    await w.users.asUser(w.ravi);
    const a = (await add(w.trip, 'Mine')).rows[0];
    await w.users.asUser(w.kim);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, a.id]))).toMatch(/not_allowed/);
    await w.users.asUser(w.ravi);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, a.id]))).toBe('ok');
    const b = (await add(w.trip, 'Admin kills')).rows[0];
    await w.users.asUser(w.asha);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, b.id]))).toBe('ok');
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, b.id]))).toMatch(/not_found/);
  });
  it('permissions: stranger, removed, left, guest row, anon get nothing; reads are member-only', async () => {
    await w.users.asUser(w.asha);
    const a = (await add(w.trip, 'Visible')).rows[0];
    for (const u of [w.sam, w.lena, w.omar]) {
      await w.users.asUser(u);
      expect(await outcome(add(w.trip, 'x'))).toMatch(/trip_not_found/);
      expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, a.id]))).toMatch(/trip_not_found/);
      expect((await w.db.query(`select * from public.trip_activities`)).rows).toHaveLength(0);
    }
    await w.users.asUser(w.ravi);
    expect((await w.db.query(`select * from public.trip_activities`)).rows.length).toBeGreaterThan(0);
    await w.users.asAnon();
    expect(await outcome(add(w.trip, 'x'))).toMatch(/permission denied/);
    expect(await outcome(w.db.query(`select * from public.trip_activities`))).toMatch(/permission denied/);
    await w.users.asUser(w.ravi);
    expect(await outcome(w.db.query(`insert into public.trip_activities (trip_id,title,activity_date,created_by) values ($1,'x','2026-12-28',$2)`, [w.trip, w.ravi]))).toMatch(/permission denied/);
    expect(await outcome(w.db.query(`select * from public.plan_context($1, false)`, [w.trip]))).toMatch(/permission denied/);
  });
  it('cross-trip ids are refused generically; archived trips are read-only', async () => {
    await w.users.asUser(w.asha);
    const x = (await add(w.other, 'Other trip act')).rows[0];
    expect(await outcome(w.db.query(`select * from public.set_activity_completed($1,$2,true)`, [w.trip, x.id]))).toMatch(/not_found/);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, x.id]))).toMatch(/not_found/);
    expect(await outcome(w.db.query(`select * from public.update_activity($1,$2,1,'T','2026-12-28')`, [w.trip, x.id]))).toMatch(/not_found/);
    // seed one then archive-check every mutation
    await w.users.asAdmin();
    const row = (await w.db.query<any>(`insert into public.trip_activities (trip_id,title,activity_date,created_by) values ($1,'Old','2026-12-28',$2) returning id`, [w.archived, w.asha])).rows[0];
    await w.users.asUser(w.asha);
    expect(await outcome(add(w.archived, 'x'))).toMatch(/trip_archived/);
    expect(await outcome(w.db.query(`select * from public.update_activity($1,$2,1,'T','2026-12-28')`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(w.db.query(`select * from public.set_activity_completed($1,$2,true)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(w.db.query(`select * from public.reorder_activities($1,'2026-12-28',$2)`, [w.archived, [row.id]]))).toMatch(/trip_archived/);
    expect((await w.db.query(`select * from public.trip_activities where trip_id=$1`, [w.archived])).rows).toHaveLength(1); // still readable
  });
  it('never touches money tables', async () => {
    await w.users.asAdmin();
    const snap = async () => JSON.stringify(await Promise.all(['expenses', 'expense_payers', 'expense_splits', 'repayments'].map(async (t) =>
      (await w.db.query(`select * from public.${t} order by 1`)).rows)));
    const before = await snap();
    await w.users.asUser(w.asha);
    const a = (await add(w.trip, 'Costly', '2026-12-28', { cost: 99999 })).rows[0];
    await w.db.query(`select * from public.set_activity_completed($1,$2,true)`, [w.trip, a.id]);
    await w.users.asAdmin();
    expect(await snap()).toBe(before);
  });
});

describe('plan_context: lock order and revalidation (migration #22)', () => {
  it('locks the trip row FIRST (FOR SHARE, the same lock order as member management and archive), then re-validates membership and role under it', async () => {
    await w.users.asAdmin();
    const src = (await w.db.query<{ s: string }>(`select pg_get_functiondef('public.plan_context(uuid, boolean)'::regprocedure) s`)).rows[0]!.s.toLowerCase().replace(/--[^\n]*/g, ''); // code only, not the explanatory comments
    const lock = src.indexOf('for share');
    const first = src.indexOf("m.status = 'active'");
    const second = src.indexOf("m.status = 'active'", first + 1);
    expect(lock).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(-1); // a cheap pre-check, so a stranger never takes a lock on someone else's trip
    expect(first).toBeLessThan(lock);
    expect(second).toBeGreaterThan(lock); // membership and role are read again AFTER the lock is held
    expect(src).not.toContain('for update'); // no needless exclusive lock
  });

  it('role and membership are read at call time: a demoted admin loses delete rights on the next write, a removed member loses everything', async () => {
    await w.users.asUser(w.ravi);
    const a = (await add(w.trip, 'Ravi plan', '2026-12-30')).rows[0];
    const b = (await add(w.trip, 'Ravi plan 2', '2026-12-30')).rows[0];
    await w.users.asAdmin();
    await w.db.query(`update public.trip_members set role = 'admin' where trip_id = $1 and user_id = $2`, [w.trip, w.kim]);
    await w.users.asUser(w.kim);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, a.id]))).toBe('ok');
    await w.users.asAdmin();
    await w.db.query(`update public.trip_members set role = 'member' where trip_id = $1 and user_id = $2`, [w.trip, w.kim]);
    await w.users.asUser(w.kim);
    expect(await outcome(w.db.query(`select public.delete_activity($1,$2)`, [w.trip, b.id]))).toMatch(/not_allowed/);
    await w.users.asAdmin();
    await w.db.query(`update public.trip_members set status = 'removed', left_at = now() where trip_id = $1 and user_id = $2`, [w.trip, w.kim]);
    await w.users.asUser(w.kim);
    expect(await outcome(add(w.trip, 'late write', '2026-12-30'))).toMatch(/trip_not_found/);
    await w.users.asAdmin();
    await w.db.query(`update public.trip_members set status = 'active', left_at = null where trip_id = $1 and user_id = $2`, [w.trip, w.kim]);
  });

  it('a non-member never learns that a trip is archived (generic answer first)', async () => {
    await w.users.asAdmin();
    await w.db.query(`update public.trips set status = 'archived' where id = $1`, [w.trip]);
    await w.users.asUser(w.sam);
    expect(await outcome(add(w.trip, 'x', '2026-12-30'))).toMatch(/trip_not_found/);
    await w.users.asUser(w.ravi);
    expect(await outcome(add(w.trip, 'x', '2026-12-30'))).toMatch(/trip_archived/);
    await w.users.asAdmin();
    await w.db.query(`update public.trips set status = 'active' where id = $1`, [w.trip]);
  });
});
