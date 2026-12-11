import { ActivityInputSchema, isoToDmy, parseDateInput, parseRupees, type ActivityDay, type ActivityInput, type ActivityRow, CoreError } from '@tripmate/core';

/** Pure helpers of the itinerary screens (no React), so they are unit tested. */
export interface ActivityFormValues {
  title: string; date: string; start: string; end: string; location: string; address: string; lat: number | null; lng: number | null; notes: string; cost: string;
}
export type ActivityFormErrors = Partial<Record<'title' | 'date' | 'start' | 'end' | 'location' | 'notes' | 'cost', string>>;

/** 5 -> "0.05"; 12000 -> "120"; 12050 -> "120.50". Two decimals like parseRupees. */
export function minorToText(minor: number | null): string {
  if (minor === null || minor === undefined) return '';
  const whole = Math.floor(minor / 100);
  const frac = minor % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

export function emptyForm(isoDate: string): ActivityFormValues {
  return { title: '', date: isoToDmy(isoDate), start: '', end: '', location: '', address: '', lat: null, lng: null, notes: '', cost: '' };
}
export function formFromActivity(a: ActivityRow): ActivityFormValues {
  return {
    title: a.title, date: isoToDmy(a.activity_date), start: a.start_time?.slice(0, 5) ?? '', end: a.end_time?.slice(0, 5) ?? '', location: a.location ?? '', address: a.address ?? '',
    lat: a.lat, lng: a.lng, notes: a.notes ?? '', cost: minorToText(a.estimated_cost_minor),
  };
}

/** "9:30" -> "09:30", "930" -> "09:30", "0930" -> "09:30"; anything else is returned trimmed (and then fails validation). */
export function normalizeTimeText(t: string): string {
  const s = t.trim();
  let m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) m = /^(\d{1,2})(\d{2})$/.exec(s);
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : s;
}

export function validateForm(v: ActivityFormValues): { input: ActivityInput } | { errors: ActivityFormErrors } {
  const errors: ActivityFormErrors = {};
  const date = parseDateInput(v.date);
  if (!date) errors.date = 'Pick a day (DD/MM/YYYY)';
  let cost: number | null = null;
  if (v.cost.trim() !== '') {
    try { cost = parseRupees(v.cost); } catch (e) { errors.cost = e instanceof CoreError ? 'Enter an amount like 1200 or 1,200.50' : 'Enter a valid amount'; }
  }
  const parsed = ActivityInputSchema.safeParse({
    title: v.title, activityDate: date ?? '', startTime: v.start.trim() ? normalizeTimeText(v.start) : null, endTime: v.end.trim() ? normalizeTimeText(v.end) : null,
    location: v.location, address: v.address, lat: v.lat, lng: v.lng, notes: v.notes, estimatedCostMinor: cost,
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const k = issue.path[0];
      const field = k === 'title' ? 'title' : k === 'startTime' ? 'start' : k === 'endTime' ? 'end' : k === 'location' ? 'location' : k === 'notes' ? 'notes' : k === 'estimatedCostMinor' ? 'cost' : k === 'activityDate' ? 'date' : null;
      if (field && !errors[field]) errors[field] = issue.message;
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) return { errors: Object.keys(errors).length ? errors : { title: 'Please check the details' } };
  return { input: parsed.data };
}

/** Delete is for the creator or a trip admin (the database decides; this only hides the button). */
export function canDeleteActivity(a: Pick<ActivityRow, 'created_by'>, userId: string | null, isAdmin: boolean): boolean {
  return isAdmin || (userId !== null && a.created_by === userId);
}

/** "Mon 5 Jan" for an ISO day (pure calendar arithmetic, no time zone). */
export function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]!;
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]!;
  return `${wd} ${d.getUTCDate()} ${mo}`;
}

/** The day to show first: today if it is in the list, else the first day that has activities, else the first day. */
export function initialDay(days: readonly ActivityDay[], today: string): string | null {
  if (days.length === 0) return null;
  if (days.some((d) => d.date === today)) return today;
  return (days.find((d) => d.activities.length > 0) ?? days[0]!).date;
}

/** "9:00 AM - 10:30 AM", "9:00 AM", "Until 10:30 AM" or "" (no times). */
export function timeRangeText(a: Pick<ActivityRow, 'start_time' | 'end_time'>, fmt: (t: string | null | undefined) => string): string {
  const s = fmt(a.start_time), e = fmt(a.end_time);
  return s && e ? `${s} - ${e}` : s || (e ? `Until ${e}` : '');
}
