import { describe, expect, it } from 'vitest';
import type { StoredExpense } from './expense';
import { expenseTotals } from "./expenseView";
import { EXPENSE_DAYS_AFTER_TRIP, EXPENSE_DAYS_BEFORE_TRIP, addDaysIso, expenseDateInWindow, expenseDateWindow, expenseSection, groupExpensesIntoSections } from './expenseDays';
import { BUDGET_WARNING_PERCENT, budgetProgress, categoryBudgetRows, myLines, mySpending, sharedLines, spendByCategory, timeSummary } from './spending';
import { canOwnerAttest, tripExperience, tripKind } from './tripKind';
import type { TripDetails, TripMember } from './tripDetails';

const m = (id: string, userId: string | null, role: 'admin' | 'member' = 'member'): TripMember => ({ id, userId, displayName: id, role, status: 'active', joinedAt: '2026-11-01T00:00:00Z', isGuest: userId === null });
const det = (members: TripMember[], status: 'active' | 'archived' = 'active') => ({ trip: { status } as never, members }) as unknown as TripDetails;

describe('trip kind: solo, owner-managed and collaborative', () => {
  it('one member and no guests is solo', () => expect(tripKind(det([m('a', 'u1', 'admin')]), false)).toBe('solo'));
  it('one account holder plus guests is owner-managed, NOT solo', () => expect(tripKind(det([m('a', 'u1', 'admin'), m('g', null)]), false)).toBe('owner_managed'));
  it('two account holders is collaborative', () => expect(tripKind(det([m('a', 'u1', 'admin'), m('b', 'u2')]), false)).toBe('collaborative'));
  it('once collaborative, always collaborative, even if only one account holder is left', () => {
    expect(tripKind(det([m('a', 'u1', 'admin'), m('g', null)]), true)).toBe('collaborative');
    expect(tripKind(det([m('a', 'u1', 'admin')]), true)).toBe('collaborative');
  });
  it('solo trips hide Balances and Repayments; the others show them', () => {
    expect(tripExperience('solo')).toEqual({ balances: false, repayments: false });
    expect(tripExperience('owner_managed')).toEqual({ balances: true, repayments: true });
    expect(tripExperience('collaborative')).toEqual({ balances: true, repayments: true });
  });
  it('only the owner-admin of a non-archived owner-managed trip is offered owner attestation', () => {
    const d = det([m('a', 'u1', 'admin'), m('g', null)]);
    expect(canOwnerAttest(d, 'u1', false)).toBe(true);
    expect(canOwnerAttest(d, 'u1', true)).toBe(false);
    expect(canOwnerAttest(d, 'u9', false)).toBe(false);
    expect(canOwnerAttest(d, null, false)).toBe(false);
    expect(canOwnerAttest(det([m('a', 'u1', 'admin'), m('g', null)], 'archived'), 'u1', false)).toBe(false);
    expect(canOwnerAttest(det([m('a', 'u1', 'admin'), m('b', 'u2')]), 'u1', false)).toBe(false);
    expect(canOwnerAttest(det([m('a', 'u1', 'admin')]), 'u1', false)).toBe(false); // solo
  });
});

describe('pre-trip and post-trip expense dates (ADR-072)', () => {
  it('the window is 365 days before the start to 180 days after the end', () => {
    expect([EXPENSE_DAYS_BEFORE_TRIP, EXPENSE_DAYS_AFTER_TRIP]).toEqual([365, 180]);
    expect(expenseDateWindow('2026-12-27', '2026-12-30')).toEqual({ from: '2025-12-27', to: '2027-06-28' });
    expect(expenseDateInWindow('2025-12-27', '2026-12-27', '2026-12-30')).toBe(true);
    expect(expenseDateInWindow('2025-12-26', '2026-12-27', '2026-12-30')).toBe(false);
    expect(expenseDateInWindow('2027-06-28', '2026-12-27', '2026-12-30')).toBe(true);
    expect(expenseDateInWindow('2027-06-29', '2026-12-27', '2026-12-30')).toBe(false);
  });
  it('adds days across month, year and leap boundaries', () => {
    expect(addDaysIso('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('nonsense', 1)).toBeNull();
  });
  it('sections: before, numbered days, after; only sections with expenses are non-empty, totals are exact', () => {
    const e = (id: string, spentOn: string, amountMinor: number) => ({ id, spentOn, amountMinor });
    const s = groupExpensesIntoSections([e('1', '2026-10-01', 500), e('2', '2026-12-27', 100), e('3', '2026-12-28', 200), e('4', '2027-01-15', 700), e('5', '2026-10-01', 50)], '2026-12-27', '2026-12-30');
    expect(s.before.map((g) => g.dateIso)).toEqual(['2026-10-01']);
    expect(s.before[0]!.totalMinor).toBe(550);
    expect(s.days.map((g) => g.dayNumber)).toEqual([1, 2]);
    expect(s.after.map((g) => g.dateIso)).toEqual(['2027-01-15']);
    expect([s.beforeTotalMinor, s.afterTotalMinor]).toEqual([550, 700]);
    const none = groupExpensesIntoSections([e('1', '2026-12-28', 5)], '2026-12-27', '2026-12-30');
    expect([none.before.length, none.after.length]).toEqual([0, 0]);
    expect(expenseSection('2026-12-26', '2026-12-27', '2026-12-30')).toBe('before');
  });
});

// ---- spending
let n = 0;
type Make = { payer: string; shares: Record<string, number>; amountMinor: number } & Partial<Omit<StoredExpense, 'shares'>>;
const exp = ({ payer, shares, ...rest }: Make): StoredExpense =>
  ({
    id: `e${++n}`, tripId: 't', title: 'x', categoryId: 'food', spentOn: '2026-12-28', notes: null, createdBy: payer, updatedBy: null, createdAt: '', updatedAt: '', version: 1,
    deleted: false, deletedAt: null, splitMethod: 'equal', payers: [{ memberId: payer, paidMinor: rest.amountMinor }],
    shares: Object.entries(shares).map(([memberId, shareMinor]) => ({ memberId, shareMinor, inputValue: null })), ...rest,
  }) as StoredExpense;

describe('my spending = personal + my share of shared; repayments excluded; nothing counted twice', () => {
  const expenses = [
    exp({ payer: 'a', amountMinor: 3000, shares: { a: 1000, b: 1000, c: 1000 } }), // shared, Asha paid all, her share 1000
    exp({ payer: 'b', amountMinor: 1200, shares: { a: 600, b: 600 } }), // shared, Ravi paid, Asha's share 600
    exp({ payer: 'a', amountMinor: 700, shares: { a: 700 }, scope: 'personal' }), // Asha's personal
    exp({ payer: 'b', amountMinor: 900, shares: { b: 900 }, scope: 'personal' }), // Ravi's personal: only his
    exp({ payer: 'a', amountMinor: 500, shares: { a: 500 }, deleted: true }), // deleted: ignored
  ];
  it('Asha: personal 700 + shares 1000 + 600; paying 3000 up front does not make it her cost', () => {
    expect(mySpending(expenses, 'a')).toEqual({ personalMinor: 700, sharedShareMinor: 1600, totalMinor: 2300, paidUpfrontMinor: 3000 });
  });
  it("Ravi's personal expense is only his; Asha's numbers do not move", () => {
    expect(mySpending(expenses, 'b')).toEqual({ personalMinor: 900, sharedShareMinor: 1600, totalMinor: 2500, paidUpfrontMinor: 1200 });
  });
  it('shared lines never include personal expenses and use the full amount', () => {
    const lines = sharedLines(expenses);
    expect(lines.map((l) => l.costMinor)).toEqual([3000, 1200]);
    expect(lines.every((l) => l.scope === 'shared')).toBe(true);
  });
  it('a shared expense I have no share in is not my cost', () => {
    expect(myLines([exp({ payer: 'a', amountMinor: 100, shares: { b: 100 } })], 'c')).toEqual([]);
  });
  it("the sum of everyone's shared costs equals the shared total (no double counting)", () => {
    const sharedOnly = expenses.filter((e) => e.scope !== 'personal' && !e.deleted);
    const perPerson = ['a', 'b', 'c'].reduce((a, id) => a + mySpending(sharedOnly, id).sharedShareMinor, 0);
    expect(perPerson).toBe(sharedLines(expenses).reduce((a, l) => a + l.costMinor, 0));
  });
});

describe('budgets', () => {
  it('no budget means no progress and no warning', () => expect(budgetProgress(null, 500).status).toBe('none'));
  it('ok below 80 percent, warning from 80 percent, over once exceeded; remaining can go negative', () => {
    expect(BUDGET_WARNING_PERCENT).toBe(80);
    expect(budgetProgress(10000, 7999)).toMatchObject({ percent: 79, status: 'ok', remainingMinor: 2001 });
    expect(budgetProgress(10000, 8000)).toMatchObject({ percent: 80, status: 'warning' });
    expect(budgetProgress(10000, 10000)).toMatchObject({ percent: 100, status: 'warning', remainingMinor: 0 });
    expect(budgetProgress(10000, 12500)).toMatchObject({ percent: 125, status: 'over', remainingMinor: -2500 });
  });
  it('category budgets compare with spending in that category only', () => {
    const lines = [
      { id: '1', spentOn: 'd', categoryId: 'food', costMinor: 600, scope: 'shared' as const },
      { id: '2', spentOn: 'd', categoryId: 'food', costMinor: 300, scope: 'shared' as const },
      { id: '3', spentOn: 'd', categoryId: 'bus', costMinor: 5000, scope: 'shared' as const },
      { id: '4', spentOn: 'd', categoryId: null, costMinor: 70, scope: 'shared' as const },
    ];
    expect(spendByCategory(lines).map((r) => [r.categoryId, r.spentMinor])).toEqual([['bus', 5000], ['food', 900], [null, 70]]);
    expect(categoryBudgetRows([{ categoryId: 'food', amountMinor: 1000 }, { categoryId: 'stay', amountMinor: 500 }], lines)).toMatchObject([
      { categoryId: 'food', spentMinor: 900, status: 'warning' },
      { categoryId: 'stay', spentMinor: 0, status: 'ok', remainingMinor: 500 },
    ]);
  });
});

describe('time: the in-trip daily average ignores pre- and post-trip spending', () => {
  const line = (spentOn: string, costMinor: number) => ({ id: spentOn + costMinor, spentOn, categoryId: null, costMinor, scope: 'shared' as const });
  const lines = [line('2026-12-01', 5000), line('2026-12-27', 1000), line('2026-12-28', 3000), line('2027-01-10', 9000)];
  it('splits before, during and after; the total counts all of it', () => {
    const t = timeSummary(lines, '2026-12-27', '2026-12-30', '2026-12-28');
    expect([t.beforeMinor, t.duringMinor, t.afterMinor, t.totalMinor]).toEqual([5000, 4000, 9000, 18000]);
  });
  it('the average uses only in-trip spending over the days elapsed (today counts)', () => {
    expect(timeSummary(lines, '2026-12-27', '2026-12-30', '2026-12-28')).toMatchObject({ daysElapsed: 2, averagePerDayMinor: 2000 });
    expect(timeSummary(lines, '2026-12-27', '2026-12-30', '2027-03-01')).toMatchObject({ daysElapsed: 4, averagePerDayMinor: 1000 }); // capped at the trip's length
  });
  it('before the trip starts there is no average yet', () => {
    expect(timeSummary(lines, '2026-12-27', '2026-12-30', '2026-12-26')).toMatchObject({ daysElapsed: 0, averagePerDayMinor: null });
  });
});

import { combineActionCounts } from './spending';
describe('Home action count: never an incomplete total presented as complete', () => {
  it('adds the counts when every trip loaded', () => {
    expect(combineActionCounts([{ tripId: 'a', ok: true, count: 2 }, { tripId: 'b', ok: true, count: 0 }, { tripId: 'c', ok: true, count: 1 }])).toEqual({ total: 3, loaded: 3, failed: 0, complete: true });
  });
  it('one failed trip makes the answer incomplete, however small the loaded sum is', () => {
    const c = combineActionCounts([{ tripId: 'a', ok: true, count: 2 }, { tripId: 'b', ok: false }]);
    expect(c.complete).toBe(false);
    expect(c.failed).toBe(1);
    expect(c.total).toBe(2); // the partial sum exists but `complete` is false: the screen must not show it as the total
  });
  it('no trips is a complete zero', () => expect(combineActionCounts([])).toEqual({ total: 0, loaded: 0, failed: 0, complete: true }));
});

describe('private expenses in totals, dashboard figures and budgets (privacy review)', () => {
  const far = exp({ payer: 'a', amountMinor: 4000, shares: { a: 4000 }, scope: 'personal', spentOn: '2026-01-02' }); // far outside a moved trip's window
  const shared = exp({ payer: 'a', amountMinor: 1000, shares: { a: 500, b: 500 } });
  it('the trip total and count are SHARED only, so they are identical for every member', () => {
    expect(expenseTotals([shared, far])).toEqual(expenseTotals([shared]));
    expect(expenseTotals([shared, far]).totalMinor).toBe(1000);
  });
  it('an out-of-window private expense still counts in MY spending and in my budget progress', () => {
    const s = mySpending([shared, far], 'a');
    expect(s.personalMinor).toBe(4000);
    expect(s.totalMinor).toBe(4500);
    expect(budgetProgress(5000, s.totalMinor).percent).toBe(90);
  });
  it('another member\'s numbers and the shared lines do not move because of it', () => {
    expect(mySpending([shared, far], 'b').totalMinor).toBe(500);
    expect(sharedLines([shared, far]).map((l) => l.costMinor)).toEqual([1000]);
    expect(spendByCategory(sharedLines([shared, far])).reduce((a, r) => a + r.spentMinor, 0)).toBe(1000);
  });
});
