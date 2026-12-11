import type { PlanFakeHandler } from './types';

/**
 * Fake Supabase handlers for the polls feature (browser checks only). State lives in ctx.backend.plan.polls:
 *   { polls: FakePoll[], failList: boolean, closeOnVote: boolean, seq: number }
 * A FakePoll keeps its votes as voterId -> optionId, so scenarios can seed other people's (and former members') votes.
 * `closeOnVote` makes the NEXT cast_vote answer `poll_closed` after closing the poll (the concurrent-close race).
 */
export interface FakePoll {
  id: string; trip_id: string; question: string; status: 'open' | 'closed'; created_by: string; created_at: string; closed_at: string | null;
  options: { id: string; label: string; position: number }[];
  votes: Record<string, string>;
}
export interface FakePollState { polls: FakePoll[]; failList: boolean; closeOnVote: boolean; seq: number }

export function pollState(plan: Record<string, any>): FakePollState {
  return (plan.polls ??= { polls: [], failList: false, closeOnVote: false, seq: 0 } as FakePollState);
}

const err = (message: string, status = 400) => ({ status, data: { code: 'P0001', message, details: null, hint: null } });

export const pollsFake: PlanFakeHandler = (ctx, url, method, body) => {
  const m = /^\/rest\/v1\/rpc\/(list_trip_polls|get_poll_results|create_poll|cast_vote|close_poll)$/.exec(url.pathname);
  if (!m || method !== 'POST') return null;
  const fn = m[1];
  const plan = (ctx.backend.plan ??= {});
  const st = pollState(plan);
  const trip = ctx.backend.trips.find((t) => t.id === body?.p_trip_id);
  const me = trip?._members?.find((x: any) => x.user_id === ctx.userId && x.status === 'active');
  if (!trip || !me) return err('trip_not_found');

  const active = (trip._members as any[]).filter((x) => x.status === 'active' && x.user_id);
  const result = (p: FakePoll) => {
    const counts = new Map<string, number>();
    for (const o of Object.values(p.votes)) counts.set(o, (counts.get(o) ?? 0) + 1);
    return {
      poll_id: p.id, question: p.question, status: p.status, created_by: p.created_by, created_at: p.created_at, closed_at: p.closed_at,
      options: p.options.map((o) => ({ option_id: o.id, label: o.label, position: o.position, votes: counts.get(o.id) ?? 0 })),
      total_votes: Object.keys(p.votes).length, my_option_id: p.votes[ctx.userId] ?? null,
      eligible_voters: active.length, eligible_voted: active.filter((a) => p.votes[a.user_id] !== undefined).length,
    };
  };
  const find = () => st.polls.find((p) => p.id === body?.p_poll_id && p.trip_id === trip.id);
  const writable = () => (trip.status === 'archived' ? err('trip_archived') : null);

  if (fn === 'list_trip_polls') {
    if (st.failList) return { status: 500, data: { message: 'boom' } };
    return { status: 200, data: st.polls.filter((p) => p.trip_id === trip.id).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).map(result) };
  }
  if (fn === 'get_poll_results') { const p = find(); return p ? { status: 200, data: result(p) } : err('poll_not_found'); }
  const blocked = writable();
  if (blocked) return blocked;
  if (fn === 'create_poll') {
    const labels: string[] = body.p_options ?? [];
    const lower = labels.map((l) => String(l).trim().toLowerCase());
    if (labels.length < 2 || labels.length > 10 || lower.some((l) => l === '') || new Set(lower).size !== lower.length) return err('invalid_options');
    const n = ++st.seq;
    const p: FakePoll = {
      id: `poll-${n}`, trip_id: trip.id, question: String(body.p_question).trim(), status: 'open', created_by: ctx.userId,
      created_at: new Date(Date.UTC(2031, 0, 1, 0, 0, n)).toISOString(), closed_at: null,
      options: labels.map((l, i) => ({ id: `poll-${n}-o${i}`, label: String(l).trim(), position: i })), votes: {},
    };
    st.polls.push(p);
    return { status: 200, data: { id: p.id, trip_id: p.trip_id, question: p.question, status: p.status, created_by: p.created_by, created_at: p.created_at, closed_at: null, closed_by: null } };
  }
  const p = find();
  if (!p) return err('poll_not_found');
  if (fn === 'cast_vote') {
    if (st.closeOnVote) { st.closeOnVote = false; p.status = 'closed'; p.closed_at = new Date().toISOString(); }
    if (p.status === 'closed') return err('poll_closed');
    if (!p.options.some((o) => o.id === body.p_option_id)) return err('option_not_found');
    if (!me.user_id) return err('not_allowed');
    p.votes[ctx.userId] = body.p_option_id; // only ever the caller's own vote
    return { status: 200, data: result(p) };
  }
  // close_poll: creator or admin, idempotent
  if (p.created_by !== ctx.userId && me.role !== 'admin') return err('not_allowed');
  if (p.status === 'open') { p.status = 'closed'; p.closed_at = new Date().toISOString(); }
  return { status: 200, data: result(p) };
};
