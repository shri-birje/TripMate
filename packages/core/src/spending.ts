import { addMinor } from './money';
import type { StoredExpense } from './expense';
import { addDaysIso, tripDayNumber } from './expenseDays';

/**
 * Spending, budgets and summaries (M8). Presentation-level maths over expenses the person is already allowed to read; nothing here changes
 * an expense, a balance or a settlement, and no budget value ever feeds a balance.
 *
 * DEFINITIONS (approved, D5):
 *   My spending = my PERSONAL expenses + my allocated SHARE of the SHARED expenses.
 *   Repayments are never spending. A shared expense I paid counts only as my share (never as the full amount I paid), so nothing is counted twice.
 *   "Paid upfront" is the money I actually paid out for shared expenses; it is NOT my cost.
 *   A budget is a planning value, never a balance or a debt.
 */

/** One expense seen as a cost to ONE view (the whole trip, or one person): the amount that view should count. */
export interface CostLine {
  id: string;
  spentOn: string;
  categoryId: string | null;
  costMinor: number;
  scope: 'shared' | 'personal';
}

const isLive = (e: StoredExpense) => !e.deleted;
export const isPersonal = (e: Pick<StoredExpense, 'scope'>): boolean => e.scope === 'personal';

/** The whole trip's shared spending: every live SHARED expense at its full amount. Personal expenses are never in it. */
export function sharedLines(expenses: readonly StoredExpense[]): CostLine[] {
  return expenses.filter((e) => isLive(e) && !isPersonal(e)).map((e) => ({ id: e.id, spentOn: e.spentOn, categoryId: e.categoryId, costMinor: e.amountMinor, scope: 'shared' as const }));
}

/** MY cost lines: my personal expenses at their amount, and my allocated share of each shared expense (expenses I have no share in are left out). */
export function myLines(expenses: readonly StoredExpense[], myMemberId: string): CostLine[] {
  const lines: CostLine[] = [];
  for (const e of expenses) {
    if (!isLive(e)) continue;
    if (isPersonal(e)) {
      if (e.createdBy === myMemberId) lines.push({ id: e.id, spentOn: e.spentOn, categoryId: e.categoryId, costMinor: e.amountMinor, scope: 'personal' });
      continue;
    }
    const share = e.shares.filter((s) => s.memberId === myMemberId).reduce((a, s) => addMinor(a, s.shareMinor), 0);
    if (share > 0) lines.push({ id: e.id, spentOn: e.spentOn, categoryId: e.categoryId, costMinor: share, scope: 'shared' });
  }
  return lines;
}

export interface MySpending {
  /** My personal expenses. */
  personalMinor: number;
  /** My allocated share of shared expenses. */
  sharedShareMinor: number;
  /** personalMinor + sharedShareMinor: what this trip has cost ME. */
  totalMinor: number;
  /** Money I paid out for shared expenses (a cash-flow figure, not my cost). */
  paidUpfrontMinor: number;
}

export function mySpending(expenses: readonly StoredExpense[], myMemberId: string): MySpending {
  const lines = myLines(expenses, myMemberId);
  const personalMinor = lines.filter((l) => l.scope === 'personal').reduce((a, l) => addMinor(a, l.costMinor), 0);
  const sharedShareMinor = lines.filter((l) => l.scope === 'shared').reduce((a, l) => addMinor(a, l.costMinor), 0);
  const paidUpfrontMinor = expenses
    .filter((e) => isLive(e) && !isPersonal(e))
    .reduce((a, e) => addMinor(a, e.payers.filter((p) => p.memberId === myMemberId).reduce((x, p) => addMinor(x, p.paidMinor), 0)), 0);
  return { personalMinor, sharedShareMinor, totalMinor: addMinor(personalMinor, sharedShareMinor), paidUpfrontMinor };
}

// ---------------------------------------------------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------------------------------------------------
export type BudgetStatus = 'none' | 'ok' | 'warning' | 'over';
export const BUDGET_WARNING_PERCENT = 80;

export interface BudgetProgress {
  budgetMinor: number | null;
  spentMinor: number;
  /** Budget minus spending; negative when over budget; null with no budget. */
  remainingMinor: number | null;
  /** Whole percent of the budget used (floor); may exceed 100; 0 with no budget. */
  percent: number;
  status: BudgetStatus;
}

/** Progress against a budget. ok below 80 percent, warning from 80 percent up to the budget, over once the budget is passed. */
export function budgetProgress(budgetMinor: number | null, spentMinor: number, warnAtPercent = BUDGET_WARNING_PERCENT): BudgetProgress {
  if (budgetMinor === null || budgetMinor <= 0) return { budgetMinor: null, spentMinor, remainingMinor: null, percent: 0, status: 'none' };
  const percent = Math.floor((spentMinor * 100) / budgetMinor);
  const status: BudgetStatus = spentMinor > budgetMinor ? 'over' : percent >= warnAtPercent ? 'warning' : 'ok';
  return { budgetMinor, spentMinor, remainingMinor: budgetMinor - spentMinor, percent, status };
}

/** Spending per category for a set of cost lines (uncategorised under null), biggest first. */
export function spendByCategory(lines: readonly CostLine[]): { categoryId: string | null; spentMinor: number }[] {
  const map = new Map<string | null, number>();
  for (const l of lines) map.set(l.categoryId, addMinor(map.get(l.categoryId) ?? 0, l.costMinor));
  return [...map.entries()].map(([categoryId, spentMinor]) => ({ categoryId, spentMinor })).sort((a, b) => b.spentMinor - a.spentMinor || String(a.categoryId).localeCompare(String(b.categoryId)));
}

export interface CategoryBudgetRow extends BudgetProgress {
  categoryId: string;
}

/** One row per category that has a budget: its budget set against what the lines spent there. Categories without a budget are not listed. */
export function categoryBudgetRows(budgets: readonly { categoryId: string; amountMinor: number }[], lines: readonly CostLine[]): CategoryBudgetRow[] {
  const spent = new Map(spendByCategory(lines).map((r) => [r.categoryId, r.spentMinor]));
  return budgets.map((b) => ({ categoryId: b.categoryId, ...budgetProgress(b.amountMinor, spent.get(b.categoryId) ?? 0) }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Time: before the trip, during it, after it
// ---------------------------------------------------------------------------------------------------------------------
export interface TimeSummary {
  /** Everything counted, whenever it was spent. */
  totalMinor: number;
  beforeMinor: number;
  duringMinor: number;
  afterMinor: number;
  /** Trip days that have started (today counts), 0 if the trip has not started, never more than the trip's length. */
  daysElapsed: number;
  /** Spending DURING the trip divided by the days elapsed, rounded to the nearest paisa; null before the trip starts. Pre- and post-trip spending never distort it. */
  averagePerDayMinor: number | null;
}

/** Splits cost lines into before / during / after the trip and works the in-trip daily average. All dates are calendar days (no time zones). */
export function timeSummary(lines: readonly CostLine[], tripStartIso: string, tripEndIso: string, todayIso: string): TimeSummary {
  let beforeMinor = 0;
  let duringMinor = 0;
  let afterMinor = 0;
  for (const l of lines) {
    if (l.spentOn < tripStartIso) beforeMinor = addMinor(beforeMinor, l.costMinor);
    else if (l.spentOn > tripEndIso) afterMinor = addMinor(afterMinor, l.costMinor);
    else duringMinor = addMinor(duringMinor, l.costMinor);
  }
  const lastDay = todayIso < tripEndIso ? todayIso : tripEndIso;
  const n = todayIso < tripStartIso ? 0 : (tripDayNumber(tripStartIso, lastDay) ?? 0);
  const daysElapsed = Math.max(0, n);
  return {
    totalMinor: addMinor(addMinor(beforeMinor, duringMinor), afterMinor),
    beforeMinor,
    duringMinor,
    afterMinor,
    daysElapsed,
    averagePerDayMinor: daysElapsed === 0 ? null : Math.round(duringMinor / daysElapsed),
  };
}

export { addDaysIso };

// ---------------------------------------------------------------------------------------------------------------------
// The Home dashboard: counting what needs the person's answer across several trips
// ---------------------------------------------------------------------------------------------------------------------
export type TripActionResult = { tripId: string; ok: true; count: number } | { tripId: string; ok: false };

export interface CombinedActionCount {
  /** The sum over the trips that DID load. Only a complete total when `complete` is true. */
  total: number;
  loaded: number;
  failed: number;
  /** True only when every trip was read. An incomplete count must never be shown as the person's total. */
  complete: boolean;
}

/** Adds up per-trip counts. One failed trip makes the whole answer incomplete (so the screen shows "could not load", not a smaller number). */
export function combineActionCounts(results: readonly TripActionResult[]): CombinedActionCount {
  let total = 0;
  let loaded = 0;
  let failed = 0;
  for (const r of results) {
    if (r.ok) {
      total += r.count;
      loaded += 1;
    } else failed += 1;
  }
  return { total, loaded, failed, complete: failed === 0 };
}
