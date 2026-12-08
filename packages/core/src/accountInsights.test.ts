import { describe, expect, it } from 'vitest';
import type { StoredExpense } from './expense';
import { accountInsights, coverage, inRange, isIsoDay, periodRange, roundedAverage, type AccountTripInput } from './accountInsights';
import { mySpending } from './spending';

const CATS = [
  { id: 'c-food', key: 'food', name: 'Food', icon: 'utensils' },
  { id: 'c-stay', key: 'stay', name: 'Stay', icon: 'bed' },
];

interface Make {
  id: string;
  spentOn: string;
  amountMinor: number;
  categoryId?: string | null;
  scope?: 'personal' | 'shared';
  createdBy?: string;
  deleted?: boolean;
  payer?: string;
  /** memberId -> share */
  shares?: Record<string, number>;
}
const exp = (x: Make): StoredExpense =>
  ({
    id: x.id,
    tripId: 't',
    title: x.id,
    amountMinor: x.amountMinor,
    categoryId: x.categoryId === undefined ? null : x.categoryId,
    spentOn: x.spentOn,
    notes: null,
    createdBy: x.createdBy ?? 'me',
    updatedBy: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    version: 1,
    deleted: x.deleted ?? false,
    deletedAt: null,
    scope: x.scope ?? 'shared',
    splitMethod: 'equal',
    payers: x.scope === 'personal' ? [] : [{ memberId: x.payer ?? 'me', paidMinor: x.amountMinor }],
    shares: x.scope === 'personal' ? [] : Object.entries(x.shares ?? { me: x.amountMinor }).map(([memberId, shareMinor]) => ({ memberId, shareMinor, inputValue: null })),
  }) as unknown as StoredExpense;

const trip = (tripId: string, expenses: StoredExpense[], currency = 'INR', memberId = 'me'): AccountTripInput => ({ tripId, tripName: 'Trip ' + tripId, currency, memberId, expenses });
const ALL = { range: { from: null, to: null }, tripId: null };

describe('account-wide Insights: what counts as MY spending', () => {
  it('counts my personal expenses plus my SHARE of shared ones, not the whole shared total', () => {
    const t = trip('a', [
      exp({ id: 'shared', spentOn: '2026-12-01', amountMinor: 120000, shares: { me: 40000, b: 40000, c: 40000 } }),
      exp({ id: 'mine', spentOn: '2026-12-02', amountMinor: 5000, scope: 'personal' }),
    ]);
    const r = accountInsights([t], CATS, ALL);
    expect(r.currencies).toHaveLength(1);
    expect(r.currencies[0]!.totalMinor).toBe(45000);
    expect(r.currencies[0]!.expenseCount).toBe(2);
  });
  it('never counts other members personal expenses, even if one were present in the data', () => {
    const t = trip('a', [exp({ id: 'theirs', spentOn: '2026-12-02', amountMinor: 99999, scope: 'personal', createdBy: 'b' }), exp({ id: 'mine', spentOn: '2026-12-02', amountMinor: 100, scope: 'personal' })]);
    expect(accountInsights([t], CATS, ALL).currencies[0]!.totalMinor).toBe(100);
  });
  it('an expense I paid for others counts only my share (the upfront payment is not counted again)', () => {
    const t = trip('a', [exp({ id: 'e', spentOn: '2026-12-01', amountMinor: 90000, payer: 'me', shares: { me: 30000, b: 30000, c: 30000 } })]);
    expect(accountInsights([t], CATS, ALL).currencies[0]!.totalMinor).toBe(30000);
  });
  it('an expense someone else paid and I have no share in costs me nothing', () => {
    const t = trip('a', [exp({ id: 'e', spentOn: '2026-12-01', amountMinor: 50000, payer: 'b', shares: { b: 50000 } })]);
    expect(accountInsights([t], CATS, ALL).currencies).toEqual([]);
  });
  it('leaves out deleted expenses', () => {
    const t = trip('a', [exp({ id: 'x', spentOn: '2026-12-01', amountMinor: 700, deleted: true, scope: 'personal' }), exp({ id: 'y', spentOn: '2026-12-01', amountMinor: 300, scope: 'personal' })]);
    expect(accountInsights([t], CATS, ALL).currencies[0]!.totalMinor).toBe(300);
  });
  it('agrees with Home / the trip view: all-time, one trip equals mySpending().totalMinor', () => {
    const ex = [
      exp({ id: '1', spentOn: '2026-11-20', amountMinor: 12345, scope: 'personal' }),
      exp({ id: '2', spentOn: '2026-12-01', amountMinor: 100001, shares: { me: 33334, b: 33334, c: 33333 } }),
      exp({ id: '3', spentOn: '2027-01-03', amountMinor: 777, deleted: true }),
    ];
    expect(accountInsights([trip('a', ex)], CATS, ALL).currencies[0]!.totalMinor).toBe(mySpending(ex, 'me').totalMinor);
  });
  it('repayments are not an input at all, so they cannot be spending', () => {
    // the function takes only expenses; this documents that a trip with no expenses gives no spending
    expect(accountInsights([trip('a', [])], CATS, ALL).currencies).toEqual([]);
  });
});

describe('account-wide Insights: periods use the expense date, including pre-trip and post-trip', () => {
  const ex = [
    exp({ id: 'pre', spentOn: '2026-11-25', amountMinor: 1000, scope: 'personal' }), // before the trip
    exp({ id: 'in', spentOn: '2026-12-10', amountMinor: 2000, scope: 'personal' }),
    exp({ id: 'post', spentOn: '2027-01-05', amountMinor: 4000, scope: 'personal' }), // after the trip
  ];
  const t = trip('a', ex);
  it('this month, this year, custom and all time', () => {
    const month = periodRange('month', '2026-12-15');
    const year = periodRange('year', '2026-12-15');
    expect(month).toEqual({ ok: true, range: { from: '2026-12-01', to: '2026-12-31' } });
    expect(year).toEqual({ ok: true, range: { from: '2026-01-01', to: '2026-12-31' } });
    if (!month.ok || !year.ok) throw new Error('x');
    expect(accountInsights([t], CATS, { range: month.range, tripId: null }).currencies[0]!.totalMinor).toBe(2000);
    expect(accountInsights([t], CATS, { range: year.range, tripId: null }).currencies[0]!.totalMinor).toBe(3000);
    expect(accountInsights([t], CATS, ALL).currencies[0]!.totalMinor).toBe(7000);
    expect(accountInsights([t], CATS, { range: { from: '2026-12-10', to: '2027-01-05' }, tripId: null }).currencies[0]!.totalMinor).toBe(6000);
  });
  it('February in a leap year ends on the 29th; the range edges are inclusive', () => {
    expect(periodRange('month', '2028-02-10')).toEqual({ ok: true, range: { from: '2028-02-01', to: '2028-02-29' } });
    expect(inRange('2026-12-10', { from: '2026-12-10', to: '2026-12-10' })).toBe(true);
    expect(inRange('2026-12-09', { from: '2026-12-10', to: null })).toBe(false);
  });
  it('rejects a bad custom range with a message', () => {
    expect(periodRange('custom', '2026-12-15', { from: '2026-12-10', to: '2026-12-01' })).toEqual({ ok: false, error: 'The start date must not be after the end date.' });
    expect(periodRange('custom', '2026-12-15', { from: '2026-02-30', to: '2026-03-01' }).ok).toBe(false);
    expect(periodRange('custom', '2026-12-15').ok).toBe(false);
    expect(isIsoDay('2026-02-29')).toBe(false);
    expect(isIsoDay('2028-02-29')).toBe(true);
  });
});

describe('account-wide Insights: trips, averages and currencies', () => {
  it('selecting one trip counts only that trip', () => {
    const a = trip('a', [exp({ id: '1', spentOn: '2026-12-01', amountMinor: 100, scope: 'personal' })]);
    const b = trip('b', [exp({ id: '2', spentOn: '2026-12-01', amountMinor: 900, scope: 'personal' })]);
    expect(accountInsights([a, b], CATS, { ...ALL, tripId: 'b' }).currencies[0]!.totalMinor).toBe(900);
    expect(accountInsights([a, b], CATS, ALL).currencies[0]!.totalMinor).toBe(1000);
  });
  it('the average divides by trips that have a cost of mine in the period, not by every trip I belong to', () => {
    const a = trip('a', [exp({ id: '1', spentOn: '2026-12-01', amountMinor: 1000, scope: 'personal' })]);
    const b = trip('b', [exp({ id: '2', spentOn: '2026-06-01', amountMinor: 3000, scope: 'personal' })]);
    const c = trip('c', []); // a trip with nothing of mine
    const all = accountInsights([a, b, c], CATS, ALL).currencies[0]!;
    expect(all.tripCount).toBe(2);
    expect(all.averagePerTripMinor).toBe(2000);
    const dec = accountInsights([a, b, c], CATS, { range: { from: '2026-12-01', to: '2026-12-31' }, tripId: null }).currencies[0]!;
    expect(dec.tripCount).toBe(1);
    expect(dec.averagePerTripMinor).toBe(1000);
  });
  it('rounds the average half up in whole minor units', () => {
    expect(roundedAverage(100, 3)).toBe(33);
    expect(roundedAverage(101, 2)).toBe(51);
    expect(roundedAverage(5, 0)).toBe(0);
  });
  it('different currencies are never added together: one group each', () => {
    const inr = trip('a', [exp({ id: '1', spentOn: '2026-12-01', amountMinor: 50000, scope: 'personal' })], 'INR');
    const usd = trip('b', [exp({ id: '2', spentOn: '2026-12-01', amountMinor: 1000, scope: 'personal' })], 'USD');
    const r = accountInsights([inr, usd], CATS, ALL);
    expect(r.currencies.map((c) => [c.currency, c.totalMinor])).toEqual([
      ['INR', 50000],
      ['USD', 1000],
    ]);
  });
  it('categories add up to the total and the tenths of percent to exactly 1000', () => {
    const t = trip('a', [
      exp({ id: '1', spentOn: '2026-12-01', amountMinor: 3333, scope: 'personal', categoryId: 'c-food' }),
      exp({ id: '2', spentOn: '2026-12-01', amountMinor: 3333, scope: 'personal', categoryId: 'c-stay' }),
      exp({ id: '3', spentOn: '2026-12-01', amountMinor: 3334, scope: 'personal', categoryId: null }),
    ]);
    const c = accountInsights([t], CATS, ALL).currencies[0]!;
    expect(c.categories.reduce((a, x) => a + x.totalMinor, 0)).toBe(c.totalMinor);
    expect(c.categories.reduce((a, x) => a + x.tenthsOfPercent, 0)).toBe(1000);
  });
  it('the monthly trend runs oldest first and fills empty months with zero, across a year boundary', () => {
    const t = trip('a', [
      exp({ id: '1', spentOn: '2026-11-30', amountMinor: 100, scope: 'personal' }),
      exp({ id: '2', spentOn: '2027-02-01', amountMinor: 300, scope: 'personal' }),
    ]);
    expect(accountInsights([t], CATS, ALL).currencies[0]!.months).toEqual([
      { month: '2026-11', totalMinor: 100 },
      { month: '2026-12', totalMinor: 0 },
      { month: '2027-01', totalMinor: 0 },
      { month: '2027-02', totalMinor: 300 },
    ]);
  });
  it('spending by trip is biggest first and sums to the total', () => {
    const a = trip('a', [exp({ id: '1', spentOn: '2026-12-01', amountMinor: 100, scope: 'personal' })]);
    const b = trip('b', [exp({ id: '2', spentOn: '2026-12-01', amountMinor: 900, scope: 'personal' })]);
    const c = accountInsights([a, b], CATS, ALL).currencies[0]!;
    expect(c.trips.map((x) => x.tripId)).toEqual(['b', 'a']);
    expect(c.trips.reduce((s, x) => s + x.totalMinor, 0)).toBe(c.totalMinor);
  });
  it('an empty account gives no currency group (the screen shows its empty state)', () => {
    expect(accountInsights([], CATS, ALL).currencies).toEqual([]);
  });
});

describe('account-wide Insights: completeness', () => {
  it('a total is authoritative only when every trip was read', () => {
    expect(coverage([{ tripId: 'a', ok: true }, { tripId: 'b', ok: true }])).toEqual({ complete: true, loaded: 2, failed: 0 });
    expect(coverage([{ tripId: 'a', ok: true }, { tripId: 'b', ok: false }])).toEqual({ complete: false, loaded: 1, failed: 1 });
    expect(coverage([])).toEqual({ complete: true, loaded: 0, failed: 0 });
  });
});

describe('account-wide Insights: spending mode (My spending / Whole trips)', () => {
  const P = { range: { from: null, to: null }, tripId: null } as const;
  const trips = (): AccountTripInput[] => [
    trip('a', [
      exp({ id: 'sh1', spentOn: '2026-10-05', amountMinor: 90000, categoryId: 'c-food', shares: { me: 30000, b: 60000 } }),
      exp({ id: 'pr1', spentOn: '2026-10-06', amountMinor: 5000, categoryId: 'c-food', scope: 'personal' }),
      exp({ id: 'pr-other', spentOn: '2026-10-06', amountMinor: 77700, scope: 'personal', createdBy: 'b' }),
      exp({ id: 'pr-del', spentOn: '2026-10-07', amountMinor: 11100, scope: 'personal', deleted: true }),
      exp({ id: 'sh-del', spentOn: '2026-10-07', amountMinor: 11100, deleted: true }),
    ]),
    trip('b', [
      exp({ id: 'sh2', spentOn: '2026-11-02', amountMinor: 20000, categoryId: 'c-stay', shares: { me: 10000, b: 10000 } }),
      exp({ id: 'pr2', spentOn: '2026-11-03', amountMinor: 3000, categoryId: 'c-stay', scope: 'personal' }),
    ]),
    trip('c', [exp({ id: 'sh3', spentOn: '2026-11-04', amountMinor: 40000, shares: { me: 20000, b: 20000 } })]),
    trip('d', [exp({ id: 'pr3', spentOn: '2026-11-05', amountMinor: 700, scope: 'personal' })], 'USD'),
  ];
  const inr = (r: ReturnType<typeof accountInsights>) => r.currencies.find((c) => c.currency === 'INR')!;
  it('defaults to My spending: shares of shared + my private, deleted and others private excluded, currencies separate', () => {
    const def = accountInsights(trips(), CATS, P);
    expect(def).toEqual(accountInsights(trips(), CATS, { ...P, mode: 'mine' }));
    const r = inr(def);
    expect(r.totalMinor).toBe(30000 + 5000 + 10000 + 3000 + 20000);
    expect(r.expenseCount).toBe(5);
    expect(r.tripCount).toBe(3);
    expect(r.averagePerTripMinor).toBe(22667);
    expect(def.currencies.find((c) => c.currency === 'USD')!.totalMinor).toBe(700);
  });
  it('Whole trips counts each live shared expense once at its total; no private, deleted; every metric follows', () => {
    const w = accountInsights(trips(), CATS, { ...P, mode: 'whole' });
    const r = inr(w);
    expect(r.totalMinor).toBe(150000);
    expect(r.expenseCount).toBe(3);
    expect(r.tripCount).toBe(3);
    expect(r.averagePerTripMinor).toBe(50000);
    expect(Object.fromEntries(r.categories.map((c) => [c.key ?? c.name, c.totalMinor]))).toMatchObject({ food: 90000, stay: 20000 });
    expect(r.categories.reduce((a, c) => a + c.totalMinor, 0)).toBe(150000);
    expect(r.months).toEqual([
      { month: '2026-10', totalMinor: 90000 },
      { month: '2026-11', totalMinor: 60000 },
    ]);
    expect(w.currencies.map((c) => c.currency)).toEqual(['INR']); // the USD trip has only a private expense
  });
  it('the example: A shared 1000 / my share 250 / private 100, B 2000 / 500 / 200 => 1050 and 3000', () => {
    const ts = [
      trip('a', [exp({ id: 'a1', spentOn: '2026-12-01', amountMinor: 100000, shares: { me: 25000, b: 75000 } }), exp({ id: 'a2', spentOn: '2026-12-01', amountMinor: 10000, scope: 'personal' })]),
      trip('b', [exp({ id: 'b1', spentOn: '2026-12-02', amountMinor: 200000, shares: { me: 50000, b: 150000 } }), exp({ id: 'b2', spentOn: '2026-12-02', amountMinor: 20000, scope: 'personal' })]),
    ];
    expect(inr(accountInsights(ts, CATS, { ...P, mode: 'mine' })).totalMinor).toBe(105000);
    expect(inr(accountInsights(ts, CATS, { ...P, mode: 'whole' })).totalMinor).toBe(300000);
  });
  it('Whole trips does not double count multiple payers, participants or split rows, and includes expenses I have no share in', () => {
    const multi = exp({ id: 'm', spentOn: '2026-12-01', amountMinor: 90000, shares: { me: 30000, b: 30000, c: 30000 } });
    (multi as unknown as { payers: unknown }).payers = [{ memberId: 'me', paidMinor: 40000 }, { memberId: 'b', paidMinor: 50000 }];
    const notMine = exp({ id: 'n', spentOn: '2026-12-02', amountMinor: 10000, shares: { b: 10000 } });
    const r = inr(accountInsights([trip('a', [multi, notMine])], CATS, { ...P, mode: 'whole' }));
    expect(r.totalMinor).toBe(100000);
    expect(r.expenseCount).toBe(2);
    expect(inr(accountInsights([trip('a', [multi, notMine])], CATS, P)).totalMinor).toBe(30000);
  });
  it('solo trip: Whole trips is the shared total of that trip; empty trips yield nothing', () => {
    const solo = trip('s', [exp({ id: 's1', spentOn: '2026-12-01', amountMinor: 5000 }), exp({ id: 's2', spentOn: '2026-12-01', amountMinor: 700, scope: 'personal' })]);
    expect(inr(accountInsights([solo], CATS, { ...P, mode: 'whole' })).totalMinor).toBe(5000);
    expect(accountInsights([trip('e', [])], CATS, { ...P, mode: 'whole' }).currencies).toEqual([]);
    expect(accountInsights([], CATS, { ...P, mode: 'whole' }).currencies).toEqual([]);
  });
  it('both modes respect the date range and the trip filter', () => {
    const nov = { from: '2026-11-01', to: '2026-11-30' };
    const mine = inr(accountInsights(trips(), CATS, { range: nov, tripId: null, mode: 'mine' }));
    expect(mine.totalMinor).toBe(33000);
    expect(mine.months).toEqual([{ month: '2026-11', totalMinor: 33000 }]);
    const whole = inr(accountInsights(trips(), CATS, { range: nov, tripId: null, mode: 'whole' }));
    expect(whole.totalMinor).toBe(60000);
    expect(whole.tripCount).toBe(2);
    expect(accountInsights(trips(), CATS, { range: { from: '2027-01-01', to: null }, tripId: null, mode: 'whole' }).currencies).toEqual([]);
    expect(accountInsights(trips(), CATS, { ...P, tripId: 'd', mode: 'whole' }).currencies).toEqual([]);
  });
});

describe('account-wide Insights: archived and inaccessible trips', () => {
  // The pure function has no notion of "archived": whatever trips the caller lists are in scope, which is how archived trips the person is an
  // active member of are included. A trip the person cannot access never reaches it (the list and the expense reads are row-level secured).
  const mineExp = (id: string) => exp({ id, spentOn: '2026-12-01', amountMinor: 80000, shares: { me: 40000, b: 40000 } });
  const archived = trip('arch', [mineExp('x1')]);
  const open = trip('open', [exp({ id: 'o1', spentOn: '2026-12-02', amountMinor: 20000, shares: { me: 10000, b: 10000 } })]);
  const P2 = { range: { from: null, to: null }, tripId: null };
  const inr = (r: ReturnType<typeof accountInsights>) => r.currencies.find((c) => c.currency === 'INR')!;

  it('an archived trip in the input is counted in both modes', () => {
    const mine = inr(accountInsights([open, archived], CATS, { ...P2, mode: 'mine' }));
    expect(mine.totalMinor).toBe(50000);
    expect(mine.tripCount).toBe(2);
    const whole = inr(accountInsights([open, archived], CATS, { ...P2, mode: 'whole' }));
    expect(whole.totalMinor).toBe(100000);
    expect(whole.trips.map((t) => t.tripId).sort()).toEqual(['arch', 'open']);
  });
  it('a trip that is not in the input (inaccessible) contributes nothing, in either mode', () => {
    for (const mode of ['mine', 'whole'] as const) {
      const without = inr(accountInsights([open, archived], CATS, { ...P2, mode }));
      expect(without.totalMinor).toBe(mode === 'mine' ? 50000 : 100000);
      expect(without.trips.some((t) => t.tripId === 'secret')).toBe(false);
    }
  });
  it('filtering to a trip that is not listed yields nothing rather than leaking another trip', () => {
    expect(accountInsights([open, archived], CATS, { ...P2, tripId: 'secret', mode: 'whole' }).currencies).toEqual([]);
  });
});
