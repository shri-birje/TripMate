import { describe, expect, it } from 'vitest';
import type { Repayment } from './repayment';
import { confirmationRoute, countByStatus, filterByStatus, groupPending, parseRepaymentFilter } from './repaymentOrganise';
import type { TripDetails, TripMember } from './tripDetails';

const m = (id: string, name: string, userId: string | null, role: 'admin' | 'member' = 'member'): TripMember => ({ id, userId, displayName: name, role, status: 'active', joinedAt: '2026-11-01T00:00:00Z', isGuest: userId === null });
const det = (members: TripMember[]): TripDetails => ({ trip: { status: 'active' } as never, members, admins: members.filter((x) => x.role === 'admin'), formerMembers: [], creatorName: null, lengthDays: 3 }) as TripDetails;
const rep = (o: Partial<Repayment>): Repayment =>
  ({ id: 'r1', tripId: 't', fromMemberId: 'ravi', toMemberId: 'asha', amountMinor: 40000, method: 'cash', note: null, status: 'pending', createdBy: 'ravi', createdAt: '2026-11-20T10:00:00Z', decidedBy: null, decidedAt: null, decisionNote: null, version: 1, ...o }) as Repayment;

describe('filters', () => {
  it('defaults to pending and ignores unknown values', () => {
    expect(parseRepaymentFilter(undefined)).toBe('pending');
    expect(parseRepaymentFilter('nonsense')).toBe('pending');
    expect(parseRepaymentFilter('rejected')).toBe('rejected');
  });
  it('the four filters together hold every repayment', () => {
    const all = [rep({ id: 'a' }), rep({ id: 'b', status: 'confirmed' }), rep({ id: 'c', status: 'rejected' }), rep({ id: 'd', status: 'cancelled' }), rep({ id: 'e', status: 'confirmed' })];
    const c = countByStatus(all);
    expect(c).toEqual({ pending: 1, confirmed: 2, rejected: 1, cancelled: 1 });
    expect(c.pending + c.confirmed + c.rejected + c.cancelled).toBe(all.length);
    expect(filterByStatus(all, 'confirmed').map((r) => r.id)).toEqual(['b', 'e']);
  });
});

describe('groupPending', () => {
  const members = [m('asha', 'Asha', 'u-asha', 'admin'), m('ravi', 'Ravi', 'u-ravi'), m('priya', 'Priya', 'u-priya')];
  const list = [rep({ id: 'toAsha' }), rep({ id: 'byAsha', fromMemberId: 'asha', toMemberId: 'priya', createdBy: 'asha' }), rep({ id: 'other', fromMemberId: 'ravi', toMemberId: 'priya' })];
  it('splits into mine to answer, waiting for others, and others, with each exactly once', () => {
    const g = groupPending({ details: det(members), userId: 'u-asha' }, list);
    expect(g.needsMyResponse.map((r) => r.id)).toEqual(['toAsha']);
    expect(g.waitingForOthers.map((r) => r.id)).toEqual(['byAsha']);
    expect(g.others.map((r) => r.id)).toEqual(['other']);
  });
  it('ignores non-pending payments', () => {
    expect(groupPending({ details: det(members), userId: 'u-asha' }, [rep({ status: 'confirmed' })])).toEqual({ needsMyResponse: [], waitingForOthers: [], others: [] });
  });
});

describe('confirmationRoute (R1 to R4b, sole-admin cases)', () => {
  const asha = m('asha', 'Asha', 'u-asha', 'admin'), ravi = m('ravi', 'Ravi', 'u-ravi'), gita = m('gita', 'Gita', null), hari = m('hari', 'Hari', null), kabir = m('kabir', 'Kabir', 'u-kabir', 'admin');
  it('1. sole admin records for a guest who pays an unrelated signed-in member: the member confirms', () => {
    expect(confirmationRoute(det([asha, ravi, gita]), { from: 'gita', to: 'ravi', createdBy: 'asha' }).kind).toBe('receiver');
  });
  it('3. sole admin pays a guest: no independent admin, nothing fabricated, valid routes offered', () => {
    const r = confirmationRoute(det([asha, ravi, gita]), { from: 'asha', to: 'gita', createdBy: 'asha' });
    expect(r.kind).toBe('none');
    expect(r.message).toMatch(/independent admin is required/i);
    expect(r.options).toEqual(['promote_admin', 'guest_claims_spot', 'cancel']);
  });
  it('3b. sole admin pays a guest and nobody else is a member: only claiming is offered, never promoting', () => {
    const r = confirmationRoute(det([asha, gita]), { from: 'asha', to: 'gita', createdBy: 'asha' });
    expect(r.options).toEqual(['guest_claims_spot', 'cancel']);
    expect(r.message).not.toMatch(/another member/);
  });
  it('4. a second admin who took no part can confirm for the guest', () => {
    const r = confirmationRoute(det([asha, kabir, gita]), { from: 'asha', to: 'gita', createdBy: 'asha' });
    expect(r.kind).toBe('independent_admin');
    expect(r.eligibleAdminIds).toEqual(['kabir']);
  });
  it('the recorder and the payer are never eligible, even if they are admins', () => {
    const r = confirmationRoute(det([asha, kabir, gita, hari]), { from: 'hari', to: 'gita', createdBy: 'kabir' });
    expect(r.eligibleAdminIds).toEqual(['asha']);
  });
  it('a guest receiver with only the recording admin: none (guest to guest, sole admin)', () => {
    expect(confirmationRoute(det([asha, gita, hari]), { from: 'hari', to: 'gita', createdBy: 'asha' }).kind).toBe('none');
  });
});
