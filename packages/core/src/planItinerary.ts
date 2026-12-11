import { z } from 'zod';
import { assertSafeMinor } from './money';
import { calendarDayNumber } from './tripDetails';

/** Itinerary rules (M9). Mirrors the DB limits of public.trip_activities. Money is integer minor units in the TRIP's currency (an estimate only). */
export const ACTIVITY_LIMITS = { title: 120, location: 200, address: 300, notes: 2000, maxCostMinor: 1_000_000_000_000, perTrip: 500 } as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const opt = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

/** Local wall-clock "HH:MM" (or "HH:MM:SS" as Postgres returns it) -> minutes since midnight, or null if invalid. */
export function timeToMinutes(t: string): number | null {
  const m = TIME.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
/** "09:00:00" -> "09:00" (what the app shows and sends); invalid -> null. */
export function normalizeTime(t: string | null | undefined): string | null {
  if (!t) return null;
  const m = TIME.exec(t);
  return m ? `${m[1]}:${m[2]}` : null;
}
/** End must not be before start when both are present (equal is allowed). */
export function isTimeRangeValid(start: string | null | undefined, end: string | null | undefined): boolean {
  const s = start ? timeToMinutes(start) : null;
  const e = end ? timeToMinutes(end) : null;
  if ((start && s === null) || (end && e === null)) return false;
  return s === null || e === null || e >= s;
}
/** "09:00" -> "9:00 AM" style label; invalid -> "". */
export function formatTime12(t: string | null | undefined): string {
  const mins = t ? timeToMinutes(t) : null;
  if (mins === null) return '';
  const h = Math.floor(mins / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(mins % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export const ActivityInputSchema = z
  .object({
    title: z.string().trim().min(1, 'Add a title').max(ACTIVITY_LIMITS.title, `Keep the title under ${ACTIVITY_LIMITS.title + 1} characters`),
    activityDate: z.string().regex(ISO_DAY, 'Pick a date').refine((d) => calendarDayNumber(d) !== null, 'Pick a real date'),
    startTime: z.string().regex(TIME, 'Use HH:MM').nullish().transform((v) => normalizeTime(v)),
    endTime: z.string().regex(TIME, 'Use HH:MM').nullish().transform((v) => normalizeTime(v)),
    location: opt(ACTIVITY_LIMITS.location),
    address: opt(ACTIVITY_LIMITS.address),
    lat: z.number().min(-90).max(90).nullish().transform((v) => v ?? null),
    lng: z.number().min(-180).max(180).nullish().transform((v) => v ?? null),
    notes: opt(ACTIVITY_LIMITS.notes),
    estimatedCostMinor: z.number().int().min(0).max(ACTIVITY_LIMITS.maxCostMinor).nullish().transform((v) => v ?? null),
  })
  .refine((v) => isTimeRangeValid(v.startTime, v.endTime), { path: ['endTime'], message: 'End time must not be before the start' })
  .refine((v) => (v.lat === null) === (v.lng === null), { path: ['lat'], message: 'Latitude and longitude go together' });
export type ActivityInput = z.output<typeof ActivityInputSchema>;

/** A row of public.trip_activities as the API returns it (bigint arrives as a number). */
export interface ActivityRow {
  id: string; trip_id: string; title: string; activity_date: string; start_time: string | null; end_time: string | null;
  location: string | null; address: string | null; lat: number | null; lng: number | null; notes: string | null;
  estimated_cost_minor: number | null; completed: boolean; sort_order: number; created_by: string; created_at: string; updated_at: string; version: number;
}

/** Argument names of add_activity. */
export function addActivityRpcArgs(tripId: string, a: ActivityInput) {
  return { p_trip_id: tripId, p_title: a.title, p_activity_date: a.activityDate, p_start_time: a.startTime, p_end_time: a.endTime, p_location: a.location,
    p_address: a.address, p_lat: a.lat, p_lng: a.lng, p_notes: a.notes, p_estimated_cost_minor: a.estimatedCostMinor };
}
/** Argument names of update_activity. */
export function updateActivityRpcArgs(tripId: string, activityId: string, expectedVersion: number, a: ActivityInput) {
  const { p_trip_id, ...rest } = addActivityRpcArgs(tripId, a);
  return { p_trip_id, p_activity_id: activityId, p_expected_version: expectedVersion, ...rest };
}

/** ISO day + n calendar days (pure calendar arithmetic, no time zone). */
export function addDays(iso: string, n: number): string | null {
  const d = calendarDayNumber(iso);
  return d === null ? null : new Date((d + n) * 86_400_000).toISOString().slice(0, 10);
}

/** Every day from start to end inclusive; [] if either is invalid or end < start. Capped at 400 days for safety. */
export function tripDays(startIso: string, endIso: string): string[] {
  const s = calendarDayNumber(startIso);
  const e = calendarDayNumber(endIso);
  if (s === null || e === null || e < s || e - s > 400) return [];
  return Array.from({ length: e - s + 1 }, (_, i) => addDays(startIso, i)!);
}

export function isWithinTrip(date: string, startIso: string, endIso: string): boolean {
  const d = calendarDayNumber(date), s = calendarDayNumber(startIso), e = calendarDayNumber(endIso);
  return d !== null && s !== null && e !== null && d >= s && d <= e;
}

/** Order inside a day: manual sort_order, then timed before untimed is NOT applied (the user's order wins), then created_at, then id. */
export function compareActivities(a: ActivityRow, b: ActivityRow): number {
  return a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}

export interface ActivityDay { date: string; outsideTrip: boolean; activities: ActivityRow[]; estimatedTotalMinor: number }

/** Sum of estimates in integer minor units (null = no estimate counts as 0). Throws if the sum is not exact. */
export function estimatedTotalMinor(items: readonly Pick<ActivityRow, 'estimated_cost_minor'>[]): number {
  let t = 0;
  for (const i of items) { t += i.estimated_cost_minor ?? 0; assertSafeMinor(t, 'estimated total'); }
  return t;
}

/**
 * Groups activities by day. Every trip day appears (even if empty), in date order; days that have activities but fall OUTSIDE the
 * trip dates are listed after/before in date order with outsideTrip = true. Nothing is ever dropped.
 */
export function groupActivitiesByDay(activities: readonly ActivityRow[], startIso: string, endIso: string): ActivityDay[] {
  const byDate = new Map<string, ActivityRow[]>();
  for (const a of activities) byDate.set(a.activity_date, [...(byDate.get(a.activity_date) ?? []), a]);
  const inRange = tripDays(startIso, endIso);
  const inSet = new Set(inRange);
  const mk = (date: string, outsideTrip: boolean): ActivityDay => {
    const list = [...(byDate.get(date) ?? [])].sort(compareActivities);
    return { date, outsideTrip, activities: list, estimatedTotalMinor: estimatedTotalMinor(list) };
  };
  const outside = [...byDate.keys()].filter((d) => !inSet.has(d)).sort();
  const before = outside.filter((d) => d < startIso).map((d) => mk(d, true));
  const after = outside.filter((d) => d >= startIso).map((d) => mk(d, true));
  return [...before, ...inRange.map((d) => mk(d, false)), ...after];
}

export function activityProgress(activities: readonly Pick<ActivityRow, 'completed'>[]) {
  const total = activities.length;
  return { total, completed: activities.filter((a) => a.completed).length };
}

/** New order of ids after moving the item at `from` to index `to` (both clamped); returns a new array (the full list the RPC needs). */
export function moveId(ids: readonly string[], from: number, to: number): string[] {
  const out = [...ids];
  if (from < 0 || from >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, x!);
  return out;
}
