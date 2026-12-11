import { describe, expect, it } from 'vitest';
import { ActivityInputSchema } from '@tripmate/core';
import { PlanError, planErrorFrom } from '../shared/planErrors';
import { addActivity, deleteActivity, getPlanSummary, listActivities, reorderActivities, setActivityCompleted, updateActivity, type ItineraryClient } from './itineraryService';

const TRIP = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
type Reply = { data: unknown; error: { code?: string; message?: string; details?: string } | null };
function fake(reply: Reply | (() => Reply) = { data: [], error: null }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const reads: { table: string; columns: string; eq: [string, string][]; order: string[] }[] = [];
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve(typeof reply === 'function' ? reply() : reply); },
    from: (table: string) => ({ select: (columns: string) => {
      const rec = { table, columns, eq: [] as [string, string][], order: [] as string[] }; reads.push(rec);
      const q: any = { eq: (c: string, v: string) => (rec.eq.push([c, v]), q), order: (c: string) => (rec.order.push(c), q), then: (ok: any, bad: any) => Promise.resolve(typeof reply === 'function' ? reply() : reply).then(ok, bad) };
      return q;
    } }),
  } as unknown as ItineraryClient;
  return { client, calls, reads };
}
const input = ActivityInputSchema.parse({ title: 'Fort', activityDate: '2030-01-02', startTime: '09:00', estimatedCostMinor: 5000 });
const fail = (message: string, extra: object = {}): Reply => ({ data: null, error: { message, ...extra } });

describe('itinerary service', () => {
  it('lists the trip rows in day, order sequence', async () => {
    const { client, reads } = fake({ data: [{ id: 'x' }], error: null });
    expect(await listActivities(client, TRIP)).toHaveLength(1);
    expect(reads[0]).toMatchObject({ table: 'trip_activities', eq: [['trip_id', TRIP]], order: ['activity_date', 'sort_order', 'created_at'] });
  });
  it('sends named arguments for add, update, delete, complete, reorder', async () => {
    const f = fake({ data: { id: 'a' }, error: null });
    await addActivity(f.client, TRIP, input);
    await updateActivity(f.client, TRIP, 'a', 3, input);
    await deleteActivity(f.client, TRIP, 'a');
    await setActivityCompleted(f.client, TRIP, 'a', true);
    await reorderActivities(f.client, TRIP, '2030-01-02', ['b', 'a']);
    expect(f.calls.map((c) => c.fn)).toEqual(['add_activity', 'update_activity', 'delete_activity', 'set_activity_completed', 'reorder_activities']);
    expect(f.calls[0]!.args).toMatchObject({ p_trip_id: TRIP, p_title: 'Fort', p_activity_date: '2030-01-02', p_start_time: '09:00', p_estimated_cost_minor: 5000 });
    expect(f.calls[1]!.args).toMatchObject({ p_activity_id: 'a', p_expected_version: 3 });
    expect(f.calls[3]!.args).toEqual({ p_trip_id: TRIP, p_activity_id: 'a', p_completed: true });
    expect(f.calls[4]!.args).toEqual({ p_trip_id: TRIP, p_activity_date: '2030-01-02', p_ordered_ids: ['b', 'a'] });
  });
  it('fills a partial summary with zeros and sends today', async () => {
    const f = fake({ data: { activities: { total: 2 } }, error: null });
    const s = await getPlanSummary(f.client, TRIP, '2030-01-01');
    expect(s.activities).toEqual({ total: 2, completed: 0, estimated_total_minor: 0 });
    expect(s.polls.awaiting_my_vote).toBe(0);
    expect(f.calls[0]).toMatchObject({ fn: 'get_trip_plan_summary', args: { p_trip_id: TRIP, p_today: '2030-01-01' } });
  });
  it('refuses a malformed trip id without calling the server', async () => {
    const f = fake();
    await expect(listActivities(f.client, 'nope')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(f.reads).toHaveLength(0);
  });
  it('maps database tokens to kinds', async () => {
    const kinds: [string, string][] = [['trip_archived', 'archived'], ['trip_not_found', 'unavailable'], ['not_found', 'not_found'], ['not_allowed', 'not_allowed'], ['reorder_mismatch', 'reorder_mismatch'], ['limit_reached', 'limit'], ['not_authenticated', 'auth'], ['invalid_request', 'invalid']];
    for (const [token, kind] of kinds) await expect(addActivity(fake(fail(token)).client, TRIP, input)).rejects.toMatchObject({ kind });
  });
  it('version_conflict carries the current version and the friendly sentence', async () => {
    const e = await updateActivity(fake(fail('version_conflict', { details: '7' })).client, TRIP, 'a', 3, input).catch((x) => x);
    expect(e).toBeInstanceOf(PlanError);
    expect(e).toMatchObject({ kind: 'conflict', currentVersion: 7 });
    expect(e.message).toMatch(/Someone else changed this/);
  });
  it('maps constraint, setup, network and unknown errors without leaking raw text', () => {
    expect(planErrorFrom({ code: '23514', message: 'violates check constraint "trip_activities_title_length"' }).kind).toBe('invalid');
    expect(planErrorFrom({ code: 'PGRST202', message: 'x' }).kind).toBe('setup');
    expect(planErrorFrom({ message: 'TypeError: Failed to fetch' }).kind).toBe('network');
    const u = planErrorFrom({ message: 'secret internal text 42' });
    expect(u.kind).toBe('unknown');
    expect(u.message).not.toMatch(/secret/);
  });
  it('turns a thrown (dropped) request into a network error', async () => {
    const client = { rpc: () => Promise.reject(new TypeError('Failed to fetch')) } as unknown as ItineraryClient;
    await expect(deleteActivity(client, TRIP, 'a')).rejects.toMatchObject({ kind: 'network' });
  });
});
