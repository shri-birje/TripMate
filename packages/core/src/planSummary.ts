/** Shape of get_trip_plan_summary (jsonb) and display helpers for the Plan hub. */
export interface TripPlanSummary {
  activities: { total: number; completed: number; estimated_total_minor: number };
  personal_packing: { total: number; packed: number };
  shared_packing: { total: number; packed: number };
  tasks: { open: number; overdue: number; assigned_to_me: number; completed: number };
  polls: { open: number; closed: number; awaiting_my_vote: number };
}
export const EMPTY_PLAN_SUMMARY: TripPlanSummary = {
  activities: { total: 0, completed: 0, estimated_total_minor: 0 }, personal_packing: { total: 0, packed: 0 }, shared_packing: { total: 0, packed: 0 },
  tasks: { open: 0, overdue: 0, assigned_to_me: 0, completed: 0 }, polls: { open: 0, closed: 0, awaiting_my_vote: 0 },
};
/** "3 of 10" style progress text; "Nothing yet" when total is 0. */
export function progressText(done: number, total: number): string {
  return total === 0 ? 'Nothing yet' : `${done} of ${total}`;
}
