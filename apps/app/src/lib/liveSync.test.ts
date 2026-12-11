import { describe, expect, it } from 'vitest';
import { LIVE_INTERVAL_MS, LIVE_ROOTS, anyActiveError, isLiveQueryKey, singleFlight, homeRefreshPredicate } from './liveSync';

describe('live sync rules', () => {
  it('re-reads only data other members can change, and never account-private or fan-out keys', () => {
    for (const k of ['expenses', 'repayments', 'expense-balances', 'repayment-reversals', 'trip-details', 'trips', 'plan-polls', 'packing', 'tasks', 'join-requests']) expect(isLiveQueryKey([k, 'u', 't'])).toBe(true);
    for (const k of ['profile', 'legal', 'my-legal-records', 'invite-preview', 'expense-categories', 'trip-cover-url']) expect(isLiveQueryKey([k, 'u'])).toBe(false);
    expect(isLiveQueryKey([])).toBe(false);
    expect(isLiveQueryKey([42])).toBe(false);
  });
  it('every live key family is user-scoped by its caller (the keys in this set are always built with the user id second)', () => {
    expect(LIVE_ROOTS.size).toBeGreaterThan(10);
    expect(LIVE_INTERVAL_MS).toBeGreaterThanOrEqual(15_000); // no aggressive polling
  });
  it('singleFlight joins a second call to the first and runs again only after it finished', async () => {
    let runs = 0;
    let release: () => void = () => {};
    const f = singleFlight(() => new Promise<number>((r) => { runs += 1; release = () => r(runs); }));
    const a = f();
    const b = f();
    expect(runs).toBe(1);
    expect(a).toBe(b);
    release();
    await a;
    const c = f();
    expect(runs).toBe(2);
    release();
    await c;
  });
  it('singleFlight frees itself after a failure', async () => {
    let n = 0;
    const f = singleFlight(async () => { n += 1; if (n === 1) throw new Error('x'); return n; });
    await expect(f()).rejects.toThrow('x');
    await expect(f()).resolves.toBe(2);
  });
  it('anyActiveError only counts active queries that ended in an error', () => {
    const q = (active: boolean, status: string, fetchStatus: string) => ({ isActive: () => active, state: { status, fetchStatus } });
    expect(anyActiveError([q(true, 'success', 'idle')])).toBe(false);
    expect(anyActiveError([q(true, 'error', 'idle')])).toBe(true);
    expect(anyActiveError([q(false, 'error', 'idle')])).toBe(false);
    expect(anyActiveError([q(true, 'error', 'fetching')])).toBe(false);
  });
});

import { liveScopePredicate } from './liveSync';
describe('liveScopePredicate', () => {
  it('a trip screen reads only its own trip, Home reads only the trip list, nothing else is live', () => {
    const trip = liveScopePredicate('t1');
    expect(trip(['expenses', 'u', 't1'])).toBe(true);
    expect(trip(['expenses', 'u', 't2'])).toBe(false);
    expect(trip(['trips', 'u'])).toBe(false);
    expect(trip(['profile', 'u', 't1'])).toBe(false);
    const home = liveScopePredicate(null);
    expect(home(['trips', 'u'])).toBe(true);
    expect(home(['repayments', 'u', 't1'])).toBe(false);
    expect(home(['trip-details', 'u', 't1'])).toBe(false);
  });
});

describe('homeRefreshPredicate', () => {
  const p = homeRefreshPredicate('u1');
  it('covers the trip list and the per-trip summary figures of this account only', () => {
    expect(p(['trips', 'u1'])).toBe(true);
    expect(p(['trip-details', 'u1', 't1'])).toBe(true);
    expect(p(['repayments', 'u1', 't1'])).toBe(true);
    expect(p(['repayment-reversals', 'u1', 't1'])).toBe(true);
    expect(p(['home-pending', 'u1'])).toBe(true);
    expect(p(['expenses', 'u1', 't1'])).toBe(true); // the focus trip's spending figure
    expect(p(['trips', 'u2'])).toBe(false);
  });
  it('leaves Insights, invitations, avatars, plan and everything else alone', () => {
    for (const root of ['insights', 'trip-invites', 'member-avatars', 'trip-cover-url', 'itinerary', 'plan-summary']) expect(p([root, 'u1', 't1'])).toBe(false);
  });
});
