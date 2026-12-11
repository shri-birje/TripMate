import {
  addActivityRpcArgs, updateActivityRpcArgs, type ActivityInput, type ActivityRow, type TripPlanSummary, EMPTY_PLAN_SUMMARY, isValidTripId,
} from '@tripmate/core';
import { PlanError, planErrorFrom, type PlanPgError } from '../shared/planErrors';

/**
 * Itinerary service (M9). The database is the authority: every write is one RPC (add_activity, update_activity, delete_activity,
 * set_activity_completed, reorder_activities); this file never writes the table. Errors are mapped from the DB tokens (shared/planErrors).
 * Estimated costs are plans only: nothing here touches expenses or balances.
 */
type Reply<T> = PromiseLike<{ data: T | null; error: PlanPgError | null }>;
interface ReadQuery<T> extends PromiseLike<{ data: T[] | null; error: PlanPgError | null }> {
  eq(column: string, value: string): ReadQuery<T>;
  order(column: string, options?: { ascending?: boolean }): ReadQuery<T>;
}
export type ItineraryFunction = 'add_activity' | 'update_activity' | 'delete_activity' | 'set_activity_completed' | 'reorder_activities' | 'get_trip_plan_summary';
export interface ItineraryClient {
  rpc(fn: ItineraryFunction, args: Record<string, unknown>): Reply<unknown>;
  from(table: 'trip_activities'): { select(columns: string): ReadQuery<ActivityRow> };
}

export const ACTIVITY_COLUMNS = 'id, trip_id, title, activity_date, start_time, end_time, location, address, lat, lng, notes, estimated_cost_minor, completed, sort_order, created_by, created_at, updated_at, version';

async function run<T>(p: Reply<T>): Promise<T> {
  let r;
  try { r = await p; } catch (e) { throw planErrorFrom(e); }
  if (r.error) throw planErrorFrom(r.error);
  return r.data as T;
}
const guard = (tripId: string) => { if (!isValidTripId(tripId)) throw new PlanError('unavailable'); };

export async function listActivities(client: ItineraryClient, tripId: string): Promise<ActivityRow[]> {
  guard(tripId);
  const rows = await run(client.from('trip_activities').select(ACTIVITY_COLUMNS).eq('trip_id', tripId).order('activity_date').order('sort_order').order('created_at'));
  return rows ?? [];
}
export async function addActivity(client: ItineraryClient, tripId: string, input: ActivityInput): Promise<ActivityRow> {
  guard(tripId);
  return run(client.rpc('add_activity', addActivityRpcArgs(tripId, input))) as Promise<ActivityRow>;
}
export async function updateActivity(client: ItineraryClient, tripId: string, activityId: string, expectedVersion: number, input: ActivityInput): Promise<ActivityRow> {
  guard(tripId);
  return run(client.rpc('update_activity', updateActivityRpcArgs(tripId, activityId, expectedVersion, input))) as Promise<ActivityRow>;
}
export async function deleteActivity(client: ItineraryClient, tripId: string, activityId: string): Promise<void> {
  guard(tripId);
  await run(client.rpc('delete_activity', { p_trip_id: tripId, p_activity_id: activityId }));
}
export async function setActivityCompleted(client: ItineraryClient, tripId: string, activityId: string, completed: boolean): Promise<ActivityRow> {
  guard(tripId);
  return run(client.rpc('set_activity_completed', { p_trip_id: tripId, p_activity_id: activityId, p_completed: completed })) as Promise<ActivityRow>;
}
/** `orderedIds` must be exactly the ids of that day's activities, in the new order. */
export async function reorderActivities(client: ItineraryClient, tripId: string, date: string, orderedIds: readonly string[]): Promise<ActivityRow[]> {
  guard(tripId);
  const rows = await run(client.rpc('reorder_activities', { p_trip_id: tripId, p_activity_date: date, p_ordered_ids: [...orderedIds] }));
  return (rows as ActivityRow[] | null) ?? [];
}
/** The Plan hub summary. `today` is the person's local calendar day (YYYY-MM-DD). */
export async function getPlanSummary(client: ItineraryClient, tripId: string, today: string): Promise<TripPlanSummary> {
  guard(tripId);
  const data = await run(client.rpc('get_trip_plan_summary', { p_trip_id: tripId, p_today: today }));
  const s = (data ?? {}) as Partial<TripPlanSummary>;
  return {
    activities: { ...EMPTY_PLAN_SUMMARY.activities, ...s.activities }, personal_packing: { ...EMPTY_PLAN_SUMMARY.personal_packing, ...s.personal_packing },
    shared_packing: { ...EMPTY_PLAN_SUMMARY.shared_packing, ...s.shared_packing }, tasks: { ...EMPTY_PLAN_SUMMARY.tasks, ...s.tasks },
    polls: { ...EMPTY_PLAN_SUMMARY.polls, ...s.polls },
  };
}
