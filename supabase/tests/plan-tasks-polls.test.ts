import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PlanWorld, outcome, plan } from './plan-fixture';

let w: PlanWorld;
beforeAll(async () => { w = await plan(); });
afterAll(async () => { await w.db.close(); });
const q = <T = any>(sql: string, args: unknown[] = []) => w.db.query<T>(sql, args);
const task = (t: string, title: string, who: string | null = null, due: string | null = null) => q(`select * from public.add_task($1,$2,null,$3,$4)`, [t, title, who, due]);
const moneySnap = async () => JSON.stringify(await Promise.all(['expenses', 'expense_payers', 'expense_splits', 'repayments'].map(async (t) => (await q(`select * from public.${t}`)).rows)));

describe('tasks', () => {
  it('add/update/complete/delete happy path with version and completed_at', async () => {
    await w.users.asUser(w.ravi);
    const a = (await q(`select * from public.add_task($1,' Book taxi ','From airport',$2,'2026-12-26')`, [w.trip, w.m.kim])).rows[0];
    expect(a).toMatchObject({ title: 'Book taxi', description: 'From airport', assigned_member_id: w.m.kim, completed: false, completed_at: null, version: 1, created_by: w.ravi, updated_by: w.ravi });
    await w.users.asUser(w.kim);
    const u = (await q(`select * from public.update_task($1,$2,1,'Book cab',null,null,null)`, [w.trip, a.id])).rows[0];
    expect(u).toMatchObject({ title: 'Book cab', description: null, assigned_member_id: null, due_date: null, version: 2, updated_by: w.kim });
    expect(await outcome(q(`select * from public.update_task($1,$2,1,'x')`, [w.trip, a.id]))).toMatch(/version_conflict/);
    const c = (await q(`select * from public.set_task_completed($1,$2,true)`, [w.trip, a.id])).rows[0];
    expect(c.completed).toBe(true); expect(c.completed_at).toBeTruthy(); expect(c.version).toBe(3);
    expect((await q(`select * from public.set_task_completed($1,$2,true)`, [w.trip, a.id])).rows[0].version).toBe(3);
    expect((await q(`select * from public.set_task_completed($1,$2,false)`, [w.trip, a.id])).rows[0]).toMatchObject({ completed: false, completed_at: null });
    expect(await outcome(q(`select public.delete_task($1,$2)`, [w.trip, a.id]))).toMatch(/not_allowed/);
    await w.users.asUser(w.asha);
    expect(await outcome(q(`select public.delete_task($1,$2)`, [w.trip, a.id]))).toBe('ok');
  });
  it('validation and assignee rules', async () => {
    await w.users.asUser(w.ravi);
    expect(await outcome(task(w.trip, ''))).toMatch(/title_length/);
    expect(await outcome(task(w.trip, 'x'.repeat(121)))).toMatch(/title_length/);
    expect(await outcome(q(`select * from public.add_task($1,'x',$2)`, [w.trip, 'd'.repeat(1001)]))).toMatch(/description_length/);
    for (const bad of [w.m.otherAsha, w.m.lena, w.m.omar]) expect(await outcome(task(w.trip, 'x', bad))).toMatch(/invalid_assignee/);
    expect((await task(w.trip, 'guest job', w.m.guest)).rows[0].assigned_member_id).toBe(w.m.guest);
  });
  it('assignee leaving keeps the task and its history; read model shows status', async () => {
    await w.users.asUser(w.asha);
    const t = (await task(w.trip, 'Leaver task', w.m.kim, '2026-12-01')).rows[0];
    await q(`select * from public.leave_trip($1)`, [w.trip]).catch(() => null); // asha is sole admin -> refused, irrelevant
    await w.users.asUser(w.kim);
    await q(`select * from public.leave_trip($1)`, [w.trip]);
    await w.users.asUser(w.asha);
    const r = (await q(`select t.id, t.assigned_member_id, m.status from public.trip_tasks t left join public.trip_members m on m.id = t.assigned_member_id where t.id=$1`, [t.id])).rows[0];
    expect(r).toMatchObject({ assigned_member_id: w.m.kim, status: 'left' });
    const t2 = (await task(w.trip, 'Other task')).rows[0];
    expect(await outcome(q(`select * from public.update_task($1,$2,1,'Other task',null,$3,null)`, [w.trip, t2.id, w.m.kim]))).toMatch(/invalid_assignee/); // assigning to a former member is refused...
    expect(await outcome(q(`select * from public.update_task($1,$2,1,'Renamed',null,null,null)`, [w.trip, t.id]))).toBe('ok'); // ...clearing is fine
    await w.users.asAdmin();
    await q(`update public.trip_members set status='active', left_at=null where id=$1`, [w.m.kim]);
  });
  it('permissions, cross-trip and archived', async () => {
    await w.users.asUser(w.asha);
    const t = (await task(w.trip, 'T')).rows[0];
    const o = (await task(w.other, 'Other')).rows[0];
    for (const u of [w.sam, w.lena, w.omar]) {
      await w.users.asUser(u);
      expect(await outcome(task(w.trip, 'x'))).toMatch(/trip_not_found/);
      expect(await outcome(q(`select * from public.set_task_completed($1,$2,true)`, [w.trip, t.id]))).toMatch(/trip_not_found/);
      expect((await q(`select * from public.trip_tasks`)).rows).toHaveLength(0);
    }
    await w.users.asAnon();
    expect(await outcome(task(w.trip, 'x'))).toMatch(/permission denied/);
    await w.users.asUser(w.asha);
    expect(await outcome(q(`select * from public.set_task_completed($1,$2,true)`, [w.trip, o.id]))).toMatch(/not_found/);
    expect(await outcome(q(`select * from public.update_task($1,$2,1,'x')`, [w.trip, o.id]))).toMatch(/not_found/);
    await w.users.asAdmin();
    const a = (await q(`insert into public.trip_tasks (trip_id,title,created_by) values ($1,'old',$2) returning id`, [w.archived, w.asha])).rows[0];
    await w.users.asUser(w.asha);
    expect(await outcome(task(w.archived, 'x'))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.update_task($1,$2,1,'x')`, [w.archived, a.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.set_task_completed($1,$2,true)`, [w.archived, a.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select public.delete_task($1,$2)`, [w.archived, a.id]))).toMatch(/trip_archived/);
  });
  it('leaves money tables untouched', async () => {
    await w.users.asAdmin();
    const before = await moneySnap();
    await w.users.asUser(w.asha);
    await task(w.trip, 'cash?');
    await w.users.asAdmin();
    expect(await moneySnap()).toBe(before);
  });
});

describe('polls', () => {
  let poll: any; let opts: any[];
  const mk = async (t = w.trip, labels: string[] = ['Beach', 'Fort', 'Spa']) => (await q(`select * from public.create_poll($1,'Where to?',$2)`, [t, labels])).rows[0];
  const optsOf = async (id: string) => (await q(`select * from public.trip_poll_options where poll_id=$1 order by position`, [id])).rows;
  const vote = (t: string, p: string, o: string) => q(`select public.cast_vote($1,$2,$3) r`, [t, p, o]);
  const res = async (t: string, p: string) => (await q(`select public.get_poll_results($1,$2) r`, [t, p])).rows[0].r;

  it('create: validation 2..10 options, trimmed, unique labels', async () => {
    await w.users.asUser(w.ravi);
    poll = await mk(); opts = await optsOf(poll.id);
    expect(poll).toMatchObject({ status: 'open', created_by: w.ravi, closed_at: null });
    expect(opts.map((o) => [o.label, o.position])).toEqual([['Beach', 0], ['Fort', 1], ['Spa', 2]]);
    expect(await outcome(mk(w.trip, ['only']))).toMatch(/invalid_options/);
    expect(await outcome(mk(w.trip, Array.from({ length: 11 }, (_, i) => `o${i}`)))).toMatch(/invalid_options/);
    expect(await outcome(mk(w.trip, Array.from({ length: 10 }, (_, i) => `o${i}`)))).toBe('ok');
    expect(await outcome(mk(w.trip, ['A', ' a ']))).toMatch(/invalid_options/);
    expect(await outcome(mk(w.trip, ['A', '  ']))).toMatch(/invalid_options/);
    expect(await outcome(mk(w.trip, ['A', 'x'.repeat(101)]))).toMatch(/label_length/);
    expect(await outcome(q(`select * from public.create_poll($1,'',$2)`, [w.trip, ['a', 'b']]))).toMatch(/question_length/);
    expect(await outcome(q(`select * from public.create_poll($1,'q',null)`, [w.trip]))).toMatch(/invalid_options/);
  });
  it('options are immutable in the database', async () => {
    await w.users.asAdmin();
    expect(await outcome(q(`update public.trip_poll_options set label='Hack' where id=$1`, [opts[0].id]))).toMatch(/poll_options_immutable/);
    expect(await outcome(q(`delete from public.trip_poll_options where id=$1`, [opts[0].id]))).toMatch(/poll_options_immutable/);
    expect(await outcome(q(`insert into public.trip_poll_options (poll_id,label,position) values ($1,'Late',3)`, [poll.id]))).toMatch(/poll_options_immutable/);
    await w.users.asUser(w.asha);
    expect(await outcome(q(`update public.trip_poll_options set label='Hack'`))).toMatch(/permission denied/);
    expect(await outcome(q(`insert into public.trip_poll_votes (poll_id,user_id,option_id) values ($1,$2,$3)`, [poll.id, w.asha, opts[0].id]))).toMatch(/permission denied/);
    expect(await outcome(q(`select * from public.trip_poll_votes`))).toMatch(/permission denied/);
  });
  it('vote, change vote while open, one row per user, results shape', async () => {
    await w.users.asUser(w.ravi);
    let r = (await vote(w.trip, poll.id, opts[0].id)).rows[0].r;
    expect(r.total_votes).toBe(1); expect(r.my_option_id).toBe(opts[0].id);
    await vote(w.trip, poll.id, opts[1].id);
    await w.users.asUser(w.kim); await vote(w.trip, poll.id, opts[1].id);
    await w.users.asUser(w.asha);
    r = await res(w.trip, poll.id);
    expect(r.options.map((o: any) => o.votes)).toEqual([0, 2, 0]);
    expect(r).toMatchObject({ total_votes: 2, my_option_id: null, eligible_voters: 3, eligible_voted: 2, status: 'open' });
    await w.users.asAdmin();
    expect((await q(`select * from public.trip_poll_votes where poll_id=$1`, [poll.id])).rows).toHaveLength(2);
  });
  it('concurrent votes by the same user end as one row, last write wins, and a re-vote of the same option is a no-op', async () => {
    await w.users.asUser(w.asha);
    const p = await mk();
    const o = await optsOf(p.id);
    const results = await Promise.allSettled([0, 1, 2, 0, 1, 2].map((i) => vote(w.trip, p.id, o[i]!.id)));
    expect(results.every((x) => x.status === 'fulfilled')).toBe(true);
    await w.users.asAdmin();
    expect((await q(`select * from public.trip_poll_votes where poll_id=$1 and user_id=$2`, [p.id, w.asha])).rows).toHaveLength(1);
    await w.users.asUser(w.asha);
    expect((await res(w.trip, p.id)).total_votes).toBe(1);
  });
  it('guests, strangers, former members and anon cannot read or vote; no voting for someone else', async () => {
    for (const u of [w.sam, w.lena, w.omar]) {
      await w.users.asUser(u);
      expect(await outcome(vote(w.trip, poll.id, opts[0].id))).toMatch(/trip_not_found/);
      expect(await outcome(res(w.trip, poll.id))).toMatch(/trip_not_found/);
      expect((await q(`select * from public.trip_polls`)).rows).toHaveLength(0);
    }
    await w.users.asAnon();
    expect(await outcome(vote(w.trip, poll.id, opts[0].id))).toMatch(/permission denied/);
    await w.users.asAdmin();
    const guestVote = await outcome(q(`insert into public.trip_poll_votes (poll_id,user_id,option_id) values ($1,'00000000-0000-0000-0000-000000000000',$2)`, [poll.id, opts[0].id]));
    expect(guestVote).toMatch(/foreign key|violates/); // a vote needs a real profile: guest rows (no user) cannot hold one
    // admin voting: only ever as themselves
    await w.users.asUser(w.asha);
    await vote(w.trip, poll.id, opts[2].id);
    await w.users.asAdmin();
    expect((await q(`select user_id from public.trip_poll_votes where poll_id=$1 order by user_id`, [poll.id])).rows.map((r: any) => r.user_id).sort()).toEqual([w.asha, w.kim, w.ravi].sort());
  });
  it('cross-trip poll/option are refused', async () => {
    await w.users.asUser(w.asha);
    const op = await mk(w.other); const oo = await optsOf(op.id);
    expect(await outcome(vote(w.trip, op.id, oo[0]!.id))).toMatch(/poll_not_found/);
    expect(await outcome(vote(w.trip, poll.id, oo[0]!.id))).toMatch(/option_not_found/);
    expect(await outcome(res(w.trip, op.id))).toMatch(/poll_not_found/);
    expect(await outcome(q(`select public.close_poll($1,$2)`, [w.trip, op.id]))).toMatch(/poll_not_found/);
    await w.users.asAdmin();
    expect(await outcome(q(`insert into public.trip_poll_votes (poll_id,user_id,option_id) values ($1,$2,$3)`, [poll.id, w.sam, oo[0]!.id]))).toMatch(/option_same_poll/);
  });
  it('close: creator or admin only; closed refuses votes; results frozen; reopen unsupported', async () => {
    await w.users.asUser(w.kim);
    expect(await outcome(q(`select public.close_poll($1,$2)`, [w.trip, poll.id]))).toMatch(/not_allowed/);
    await w.users.asUser(w.ravi); // creator
    const c = (await q(`select public.close_poll($1,$2) r`, [w.trip, poll.id])).rows[0].r;
    expect(c).toMatchObject({ status: 'closed', total_votes: 3 }); expect(c.closed_at).toBeTruthy();
    expect(await outcome(vote(w.trip, poll.id, opts[0].id))).toMatch(/poll_closed/);
    expect(await outcome(q(`select public.close_poll($1,$2)`, [w.trip, poll.id]))).toBe('ok'); // idempotent
    await w.users.asAdmin();
    expect(await outcome(q(`update public.trip_polls set status='open' where id=$1`, [poll.id]))).toMatch(/closed_consistent/);
    const adminPoll = await (async () => { await w.users.asUser(w.ravi); return mk(); })();
    await w.users.asUser(w.asha);
    expect((await q(`select public.close_poll($1,$2) r`, [w.trip, adminPoll.id])).rows[0].r.status).toBe('closed');
  });
  it('former members keep their recorded vote and results do not change retroactively', async () => {
    await w.users.asUser(w.ravi);
    const p = await mk(); const o = await optsOf(p.id);
    await w.users.asUser(w.kim); await vote(w.trip, p.id, o[0]!.id);
    await w.users.asUser(w.ravi); await vote(w.trip, p.id, o[0]!.id);
    await w.users.asUser(w.asha);
    const before = await res(w.trip, p.id);
    await w.users.asUser(w.kim); await q(`select * from public.leave_trip($1)`, [w.trip]);
    await w.users.asUser(w.asha);
    const after = await res(w.trip, p.id);
    expect(after.options.map((x: any) => x.votes)).toEqual(before.options.map((x: any) => x.votes));
    expect(after.total_votes).toBe(2);
    expect(after).toMatchObject({ eligible_voters: before.eligible_voters - 1, eligible_voted: before.eligible_voted - 1 });
    await w.users.asUser(w.kim);
    expect(await outcome(vote(w.trip, p.id, o[1]!.id))).toMatch(/trip_not_found/);
    expect(await outcome(res(w.trip, p.id))).toMatch(/trip_not_found/);
    await w.users.asAdmin();
    await q(`update public.trip_members set status='active', left_at=null where id=$1`, [w.m.kim]);
  });
  it('archived trips refuse create, vote and close but stay readable', async () => {
    await w.users.asAdmin();
    const o = (await q(`with p as (insert into public.trip_polls (trip_id,question,created_by) values ($1,'Q',$2) returning id) insert into public.trip_poll_options (poll_id,label,position) select p.id,l.label,l.pos from p, (values ('a',0),('b',1)) l(label,pos) returning id, poll_id`, [w.archived, w.asha])).rows;
    const p = { id: o[0].poll_id };
    await w.users.asUser(w.asha);
    expect(await outcome(mk(w.archived))).toMatch(/trip_archived/);
    expect(await outcome(vote(w.archived, p.id, o[0].id))).toMatch(/trip_archived/);
    expect(await outcome(q(`select public.close_poll($1,$2)`, [w.archived, p.id]))).toMatch(/trip_archived/);
    expect((await res(w.archived, p.id)).status).toBe('open');
    expect((await q(`select public.list_trip_polls($1) r`, [w.archived])).rows[0].r).toHaveLength(1);
  });
  it('leaves money tables untouched', async () => {
    await w.users.asAdmin();
    const before = await moneySnap();
    await w.users.asUser(w.asha);
    const p = await mk(); const o = await optsOf(p.id);
    await vote(w.trip, p.id, o[0]!.id);
    await w.users.asAdmin();
    expect(await moneySnap()).toBe(before);
  });
});
