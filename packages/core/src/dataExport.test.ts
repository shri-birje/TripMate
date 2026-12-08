import { describe, expect, it } from 'vitest';
import type { StoredExpense } from './expense';
import type { Repayment } from './repayment';
import type { Trip } from './trip';
import type { TripMember } from './tripDetails';
import { buildDataExport, type DataExportInput } from './dataExport';

const m = (id: string, name: string, userId: string | null = 'u-' + id): TripMember => ({ id, userId, displayName: name, role: 'member', status: 'active', joinedAt: '2026-11-01T00:00:00Z', isGuest: userId === null });
const ME = m('me', 'Asha');
const RAVI = m('ravi', 'Ravi');
const trip = { id: 't1', name: 'Goa', destination: 'Goa', startDate: '2026-12-27', endDate: '2026-12-30', currency: 'INR', status: 'active', budgetMinor: null } as unknown as Trip;
const ex = (id: string, o: Partial<StoredExpense>): StoredExpense =>
  ({ id, tripId: 't1', title: id, amountMinor: 1000, categoryId: null, spentOn: '2026-12-28', notes: null, createdBy: 'me', deleted: false, scope: 'shared', payers: [{ memberId: 'ravi', paidMinor: 1000 }], shares: [{ memberId: 'me', shareMinor: 500 }, { memberId: 'ravi', shareMinor: 500 }], ...o }) as unknown as StoredExpense;
const rep = (id: string, from: string, to: string): Repayment => ({ id, tripId: 't1', fromMemberId: from, toMemberId: to, amountMinor: 100, method: 'upi', note: null, status: 'confirmed', createdBy: 'u', createdAt: '2026-12-29T00:00:00Z', confirmationBasis: 'counterparty' }) as unknown as Repayment;

const input = (expenses: StoredExpense[], repayments: Repayment[] = [], myBudgetMinor: number | null = 5000): DataExportInput => ({
  generatedAt: '2026-12-02T00:00:00Z',
  account: { email: 'asha@example.com', displayName: 'Asha' },
  agreements: [{ kind: 'terms', version: 'v1', acceptedAt: '2026-12-01T00:00:00Z' }],
  trips: [{ trip, me: ME, members: [ME, RAVI], expenses, repayments, myBudgetMinor }],
});

describe('data export privacy', () => {
  it('never contains another member\'s private expense, even if handed one', () => {
    const out = buildDataExport(input([ex('shared', {}), ex('ravi-secret', { scope: 'personal', createdBy: 'ravi', title: 'SECRET-GIFT' }), ex('mine', { scope: 'personal', createdBy: 'me', title: 'MY-PRIVATE' })]));
    const text = JSON.stringify(out);
    expect(text).not.toContain('SECRET-GIFT');
    expect(text).toContain('MY-PRIVATE');
    expect(out.trips[0]!.myPrivateExpenses.map((e) => e.title)).toEqual(['MY-PRIVATE']);
    expect(out.trips[0]!.sharedExpenses.map((e) => e.title)).toEqual(['shared']);
  });
  it('a private expense never appears among the shared ones', () => {
    const out = buildDataExport(input([ex('mine', { scope: 'personal', createdBy: 'me' })]));
    expect(out.trips[0]!.sharedExpenses).toEqual([]);
  });
  it('leaves out deleted expenses', () => {
    const out = buildDataExport(input([ex('gone', { deleted: true }), ex('gone-private', { deleted: true, scope: 'personal', createdBy: 'me' })]));
    expect(out.trips[0]!.sharedExpenses).toEqual([]);
    expect(out.trips[0]!.myPrivateExpenses).toEqual([]);
  });
  it('contains no other person\'s email, user id or any identifier of an account', () => {
    const text = JSON.stringify(buildDataExport(input([ex('shared', {})])));
    expect(text).not.toContain('u-ravi');
    expect(text).not.toContain('u-me');
    expect((text.match(/@/g) ?? []).length).toBe(1); // only the caller's own email
  });
  it('contains only the caller\'s own budget and own repayments', () => {
    const out = buildDataExport(input([], [rep('mine', 'me', 'ravi'), rep('theirs', 'ravi', 'someone-else')], 7777));
    expect(out.trips[0]!.myBudgetMinor).toBe(7777);
    expect(out.trips[0]!.myRepayments).toHaveLength(1);
    expect(out.trips[0]!.myRepayments[0]).toMatchObject({ from: 'Asha', to: 'Ravi' });
  });
  it('people the trip no longer lists appear as Former member, not by id', () => {
    const out = buildDataExport(input([ex('e', { payers: [{ memberId: 'gone-id', paidMinor: 1000 }] as never })]));
    expect(out.trips[0]!.sharedExpenses[0]!.paidBy[0]!.name).toBe('Former member');
  });
  it('carries the caller\'s agreements, and states its version', () => {
    const out = buildDataExport(input([]));
    expect(out.agreements).toEqual([{ kind: 'terms', version: 'v1', acceptedAt: '2026-12-01T00:00:00Z' }]);
    expect(out.version).toBe(1);
  });
});
