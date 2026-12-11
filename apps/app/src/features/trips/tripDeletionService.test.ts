import { describe, expect, it, vi } from 'vitest';
import { BLOCKER_TEXT, deleteTrip, deletionAdvice, deletionWarning, getDeletionEligibility, nameMatches, toDeletionError, TripDeletionError, type DeletionClient } from './tripDeletionService';

const T = '11111111-1111-4111-8111-111111111111';
const ok = (data: unknown): DeletionClient['rpc'] => async () => ({ data, error: null });
const bad = (message: string, extra: Record<string, unknown> = {}): DeletionClient['rpc'] => async () => ({ data: null, error: { message, ...extra } });
const row = { eligible: true, blockers: [], has_data: false, expense_count: 0, repayment_count: 0, guest_count: 0, plan_item_count: 0, budget_set: false };

describe('eligibility', () => {
  it('parses the database answer, ignoring unknown blockers', async () => {
    const e = await getDeletionEligibility({ rpc: ok([{ ...row, eligible: false, blockers: ['collaborative_history', 'made_up'], has_data: true, expense_count: 3, plan_item_count: 2 }]) }, T);
    expect(e).toMatchObject({ eligible: false, blockers: ['collaborative_history'], hasData: true, expenseCount: 3, planItemCount: 2 });
  });
  it('maps refusals to fixed sentences and never leaks raw text', async () => {
    await expect(getDeletionEligibility({ rpc: bad('trip_not_found') }, T)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(getDeletionEligibility({ rpc: bad('Failed to fetch') }, T)).rejects.toMatchObject({ kind: 'network' });
    await expect(getDeletionEligibility({ rpc: ok([{ nonsense: 1 }]) }, T)).rejects.toMatchObject({ kind: 'unknown' });
    await expect(getDeletionEligibility({ rpc: ok([row]) }, 'not-a-uuid')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('deleteTrip', () => {
  it('returns the cover paths to clean up after the commit', async () => {
    const rpc = vi.fn(ok([{ deleted: true, cleanup_paths: [`${T}/a.jpg`, 7] }]));
    expect(await deleteTrip({ rpc }, T, 'Goa')).toEqual({ cleanupPaths: [`${T}/a.jpg`], alreadyGone: false });
    expect(rpc).toHaveBeenCalledWith('delete_trip', { p_trip_id: T, p_confirm_name: 'Goa' });
  });
  it('a repeated or racing request (trip already gone) is success, not an error', async () => {
    expect(await deleteTrip({ rpc: bad('trip_not_found') }, T, null)).toEqual({ cleanupPaths: [], alreadyGone: true });
  });
  it('explains every refusal in plain words', async () => {
    await expect(deleteTrip({ rpc: bad('not_owner') }, T, null)).rejects.toMatchObject({ kind: 'not_owner' });
    await expect(deleteTrip({ rpc: bad('confirm_name_mismatch') }, T, 'x')).rejects.toMatchObject({ kind: 'name' });
    await expect(deleteTrip({ rpc: bad('not_deletable', { details: 'unsettled_balances,trip_archived' }) }, T, 'x')).rejects.toMatchObject({ kind: 'not_deletable', blockers: ['unsettled_balances', 'trip_archived'] });
    await expect(deleteTrip({ rpc: bad('rate_limited', { code: 'PT429' }) }, T, 'x')).rejects.toMatchObject({ kind: 'rate' });
    await expect(deleteTrip({ rpc: bad('Failed to fetch') }, T, 'x')).rejects.toMatchObject({ kind: 'network' });
    await expect(deleteTrip({ rpc: ok([{ deleted: false }]) }, T, 'x')).rejects.toBeInstanceOf(TripDeletionError);
  });
  it('toDeletionError never returns database text', () => {
    expect(toDeletionError({ message: 'insert into secrets values (...)' }).message).toBe('Something went wrong. Please try again.');
  });
});

describe('wording', () => {
  it('empty trip: the simple sentence; trip with data: the full warning; planning mentioned only when there is some', () => {
    expect(deletionWarning('Goa', { hasData: false, planItemCount: 0 })).toBe('Delete "Goa"? This trip will be permanently removed.');
    expect(deletionWarning('Goa', { hasData: true, planItemCount: 0 })).toBe('Delete "Goa"? This will permanently delete this trip and its associated expenses, budgets and other trip data. This action cannot be undone.');
    expect(deletionWarning('Goa', { hasData: true, planItemCount: 3 })).toContain('itinerary, packing lists, tasks and polls');
    expect(deletionWarning('Goa', { hasData: true, planItemCount: 0 })).not.toMatch(/itinerary/);
  });
  it('the name must match exactly (case sensitive); spaces at the ends are forgiven', () => {
    expect(nameMatches('Goa 2026', 'Goa 2026')).toBe(true);
    expect(nameMatches(' Goa 2026 ', 'Goa 2026')).toBe(true);
    expect(nameMatches('goa 2026', 'Goa 2026')).toBe(false);
    expect(nameMatches('', '')).toBe(false);
  });
  it('archive is offered for an active trip the person administers when history blocks deletion, never for an archived trip', () => {
    const e = { eligible: false, blockers: ['collaborative_history' as const], hasData: true, expenseCount: 1, repaymentCount: 0, guestCount: 0, planItemCount: 0, budgetSet: false };
    expect(deletionAdvice(e, { archived: false, isAdmin: true })).toEqual({ reasons: [BLOCKER_TEXT.collaborative_history], offerArchive: true });
    expect(deletionAdvice(e, { archived: true, isAdmin: true }).offerArchive).toBe(false);
    expect(deletionAdvice(e, { archived: false, isAdmin: false }).offerArchive).toBe(false);
    expect(deletionAdvice({ ...e, blockers: ['trip_archived'] }, { archived: true, isAdmin: true }).offerArchive).toBe(false);
  });
});
