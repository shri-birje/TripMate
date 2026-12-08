import { addMinor } from './money';
import type { StoredExpense } from './expense';
import { summarizeByCategory, type CategoryInsight, type InsightCategoryInput } from './expenseInsights';
import { myLines, sharedLines } from './spending';

/**
 * Account-wide Insights (M8.1): what the signed-in person's travel has cost THEM across every trip they can read.
 *
 * DEFINITION (the same one as Home and the trip's "My spending" view):
 *   My spending = my PERSONAL expenses + my allocated SHARE of the SHARED expenses.
 * It never counts other people's personal expenses (they are never readable), never the whole trip's shared total as mine, never repayments,
 * never the money I paid upfront a second time, and never deleted expenses. Each expense is dated by its own `spentOn`, so a legitimate
 * pre-trip or post-trip expense belongs to the month it happened in, whatever the trip's dates are.
 *
 * CURRENCIES: amounts in different currencies are NEVER added together (there is no approved conversion model). The result is one group per
 * currency, each with its own total, charts and average.
 *
 * AVERAGE: "average per trip" = that currency's total / the number of trips that have at least one of MY costs inside the chosen period and
 * trip filter (a trip with nothing of mine in the period is not in the denominator). Rounded to the nearest minor unit, halves up.
 */

export type PeriodKind = 'all' | 'month' | 'year' | 'custom';

export interface SpendingDateRange {
  /** First day included (YYYY-MM-DD), or null for "from the beginning". */
  from: string | null;
  /** Last day included (YYYY-MM-DD), or null for "to the end". */
  to: string | null;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
export function isIsoDay(s: string): boolean {
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDayOf = (year: number, month1: number) => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/** The date range for a period choice, relative to `todayIso` (the person's own today). A bad custom range gives `null` and an error. */
export function periodRange(kind: PeriodKind, todayIso: string, custom?: { from: string; to: string }): { ok: true; range: SpendingDateRange } | { ok: false; error: string } {
  if (kind === 'all') return { ok: true, range: { from: null, to: null } };
  const y = Number(todayIso.slice(0, 4));
  const m = Number(todayIso.slice(5, 7));
  if (kind === 'month') return { ok: true, range: { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDayOf(y, m))}` } };
  if (kind === 'year') return { ok: true, range: { from: `${y}-01-01`, to: `${y}-12-31` } };
  if (!custom || !isIsoDay(custom.from) || !isIsoDay(custom.to)) return { ok: false, error: 'Enter both dates as day-month-year.' };
  if (custom.from > custom.to) return { ok: false, error: 'The start date must not be after the end date.' };
  return { ok: true, range: { from: custom.from, to: custom.to } };
}

export interface AccountTripInput {
  tripId: string;
  tripName: string;
  currency: string;
  /** The person's own member id on this trip. */
  memberId: string;
  /** Every expense of the trip that the person can read (deleted ones flagged). */
  expenses: readonly StoredExpense[];
}

export interface TripSpend {
  tripId: string;
  tripName: string;
  totalMinor: number;
  expenseCount: number;
}

export interface MonthSpend {
  /** YYYY-MM */
  month: string;
  totalMinor: number;
}

export interface CurrencyInsights {
  currency: string;
  totalMinor: number;
  /** Number of my cost lines (one per expense that costs me something). */
  expenseCount: number;
  /** Trips with at least one cost of mine in the period: the denominator of the average. */
  tripCount: number;
  /** total / tripCount, rounded half up; 0 when there is no trip. */
  averagePerTripMinor: number;
  categories: CategoryInsight[];
  /** Oldest month first. Months with no spending between the first and last month are included as zero, so a trend has no gaps. */
  months: MonthSpend[];
  /** Biggest first. */
  trips: TripSpend[];
}

export interface AccountInsights {
  /** One group per currency, biggest total first. Empty when there is no spending in the period. */
  currencies: CurrencyInsights[];
}

export interface AccountInsightsOptions {
  range: SpendingDateRange;
  /** Only this trip, or null for all trips. */
  tripId: string | null;
  /**
   * 'mine' (default) = my private expenses + my share of shared expenses.
   * 'whole' = the combined SHARED expenditure of the trips (each live shared expense once, at its full amount, as the per-trip "Whole trip" view does);
   * no private expense of anybody, and no repayment, is ever in it.
   * Same metric definitions in both; the mode only decides which cost lines are counted.
   */
  mode?: SpendingMode;
}

export type SpendingMode = 'mine' | 'whole';

export const inRange = (day: string, r: SpendingDateRange): boolean => (r.from === null || day >= r.from) && (r.to === null || day <= r.to);

/** All month keys from `first` to `last` inclusive (both YYYY-MM). */
function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let y = Number(first.slice(0, 4));
  let m = Number(first.slice(5, 7));
  const ly = Number(last.slice(0, 4));
  const lm = Number(last.slice(5, 7));
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${pad(m)}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Halves round up; integer arithmetic only (amounts are whole minor units). */
export function roundedAverage(totalMinor: number, count: number): number {
  if (count <= 0) return 0;
  return Number((BigInt(totalMinor) * 2n + BigInt(count)) / (BigInt(count) * 2n));
}

export function accountInsights(trips: readonly AccountTripInput[], categories: readonly InsightCategoryInput[], options: AccountInsightsOptions): AccountInsights {
  const byCurrency = new Map<string, { lines: { categoryId: string | null; amountMinor: number; deleted: false }[]; trips: Map<string, TripSpend>; months: Map<string, number> }>();
  for (const t of trips) {
    if (options.tripId !== null && t.tripId !== options.tripId) continue;
    // myLines already leaves out deleted expenses, other people's personal expenses and expenses I have no share in;
    // sharedLines is one line per live shared expense at its total amount (never summed from payer/split rows).
    for (const line of options.mode === 'whole' ? sharedLines(t.expenses) : myLines(t.expenses, t.memberId)) {
      if (!inRange(line.spentOn, options.range)) continue;
      if (line.costMinor <= 0) continue;
      let g = byCurrency.get(t.currency);
      if (!g) {
        g = { lines: [], trips: new Map(), months: new Map() };
        byCurrency.set(t.currency, g);
      }
      g.lines.push({ categoryId: line.categoryId, amountMinor: line.costMinor, deleted: false });
      const ts = g.trips.get(t.tripId) ?? { tripId: t.tripId, tripName: t.tripName, totalMinor: 0, expenseCount: 0 };
      ts.totalMinor = addMinor(ts.totalMinor, line.costMinor);
      ts.expenseCount += 1;
      g.trips.set(t.tripId, ts);
      const month = line.spentOn.slice(0, 7);
      g.months.set(month, addMinor(g.months.get(month) ?? 0, line.costMinor));
    }
  }
  const currencies: CurrencyInsights[] = [...byCurrency.entries()].map(([currency, g]) => {
    const summary = summarizeByCategory(g.lines, categories);
    const keys = [...g.months.keys()].sort();
    const months = keys.length === 0 ? [] : monthsBetween(keys[0]!, keys[keys.length - 1]!).map((month) => ({ month, totalMinor: g.months.get(month) ?? 0 }));
    const tripList = [...g.trips.values()].sort((a, b) => b.totalMinor - a.totalMinor || a.tripName.localeCompare(b.tripName) || a.tripId.localeCompare(b.tripId));
    return {
      currency,
      totalMinor: summary.totalMinor,
      expenseCount: summary.expenseCount,
      tripCount: tripList.length,
      averagePerTripMinor: roundedAverage(summary.totalMinor, tripList.length),
      categories: summary.categories,
      months,
      trips: tripList,
    };
  });
  currencies.sort((a, b) => b.totalMinor - a.totalMinor || a.currency.localeCompare(b.currency));
  return { currencies };
}

/** What the page must say about the trips it could and could not read: a total is only authoritative when EVERY requested trip was read. */
export interface CoverageInput {
  tripId: string;
  ok: boolean;
}
export interface Coverage {
  complete: boolean;
  loaded: number;
  failed: number;
}
export function coverage(results: readonly CoverageInput[]): Coverage {
  const failed = results.filter((r) => !r.ok).length;
  return { complete: failed === 0, loaded: results.length - failed, failed };
}
