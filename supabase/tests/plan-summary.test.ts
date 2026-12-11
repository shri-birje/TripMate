import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PlanWorld, outcome, plan } from './plan-fixture';

let w: PlanWorld;
beforeAll(async () => { w = await plan(); });
afterAll(async () => { await w.db.close(); });
const q = <T = any>(sql: string, args: unknown[] = []) => w.db.query<T>(sql, args);
const summary = async (t: string, today = '2026-12-10') => (await q(`select public.get_trip_plan_summary($1,$2) r`, [t, today])).rows[0].r;

describe('get_trip_plan_summary', () => {
  it('empty trip is all zeros', async () => {
    await w.users.asUser(w.asha);
    expect(await summary(w.trip)).toEqual({
      activities: { total: 0, completed: 0, estimated_total_minor: 0 }, personal_packing: { total: 0, packed: 0 }, shared_packing: { total: 0, packed: 0 },
      tasks: { open: 0, overdue: 0, assigned_to_me: 0, completed: 0 }, polls: { open: 0, closed: 0, awaiting_my_vote: 0 },
    });
  });
  it('counts per viewer', async () => {
    await w.users.asUser(w.asha);
    const a1 = (await q(`select * from public.add_activity($1,'A','2026-12-28',null,null,null,null,null,null,null,150000)`, [w.trip])).rows[0];
    await q(`select * from public.add_activity($1,'B','2026-11-01',null,null,null,null,null,null,null,25050)`, [w.trip]);
    await q(`select * from public.add_activity($1,'C','2026-12-28')`, [w.trip]);
    await q(`select * from public.set_activity_completed($1,$2,true)`, [w.trip, a1.id]);
    const p1 = (await q(`select * from public.add_personal_packing_item($1,'Hat')`, [w.trip])).rows[0];
    await q(`select * from public.add_personal_packing_item($1,'Cap')`, [w.trip]);
    await q(`select * from public.set_personal_packing_packed($1,$2,true)`, [w.trip, p1.id]);
    const s1 = (await q(`select * from public.add_shared_packing_item($1,'Tent')`, [w.trip])).rows[0];
    await q(`select * from public.add_shared_packing_item($1,'Stove')`, [w.trip]);
    await q(`select * from public.set_shared_packing_packed($1,$2,true)`, [w.trip, s1.id]);
    const t = async (title: string, who: string | null, due: string | null) => (await q(`select * from public.add_task($1,$2,null,$3,$4)`, [w.trip, title, who, due])).rows[0];
    const t1 = await t('overdue mine', w.m.asha, '2026-12-09');
    await t('due today mine', w.m.asha, '2026-12-10');
    await t('overdue kim', w.m.kim, '2026-12-01');
    await t('no due', null, null);
    await q(`select * from public.set_task_completed($1,$2,true)`, [w.trip, (await t('done', w.m.asha, '2026-01-01')).id]);
    const open = (await q(`select * from public.create_poll($1,'Q1',$2)`, [w.trip, ['a', 'b']])).rows[0];
    await q(`select * from public.create_poll($1,'Q2',$2)`, [w.trip, ['a', 'b']]);
    const closed = (await q(`select * from public.create_poll($1,'Q3',$2)`, [w.trip, ['a', 'b']])).rows[0];
    await q(`select public.close_poll($1,$2)`, [w.trip, closed.id]);
    const o = (await q(`select id from public.trip_poll_options where poll_id=$1 order by position`, [open.id])).rows;
    await q(`select public.cast_vote($1,$2,$3)`, [w.trip, open.id, o[0].id]);
    expect(t1.id).toBeTruthy();
    expect(await summary(w.trip)).toEqual({
      activities: { total: 3, completed: 1, estimated_total_minor: 175050 }, personal_packing: { total: 2, packed: 1 }, shared_packing: { total: 2, packed: 1 },
      tasks: { open: 4, overdue: 2, assigned_to_me: 2, completed: 1 }, polls: { open: 2, closed: 1, awaiting_my_vote: 1 },
    });
    expect((await summary(w.trip, '2026-12-11')).tasks.overdue).toBe(3);
    await w.users.asUser(w.ravi); // own personal list is empty, tasks not assigned, both open polls await him
    expect(await summary(w.trip)).toMatchObject({ personal_packing: { total: 0, packed: 0 }, tasks: { assigned_to_me: 0, open: 4 }, polls: { awaiting_my_vote: 2 } });
  });
  it('refused for non-members and anon; works on archived trips; other trips unaffected', async () => {
    for (const u of [w.sam, w.lena, w.omar]) { await w.users.asUser(u); expect(await outcome(summary(w.trip))).toMatch(/trip_not_found/); }
    await w.users.asAnon();
    expect(await outcome(summary(w.trip))).toMatch(/permission denied/);
    await w.users.asUser(w.asha);
    expect((await summary(w.archived)).activities.total).toBe(0);
    expect((await summary(w.other)).activities.total).toBe(0);
  });
});
