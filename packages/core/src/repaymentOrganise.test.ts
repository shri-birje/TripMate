import { describe, expect, it } from 'vitest';
import type { Repayment } from './repayment';
import { confirmationRoute, countByStatus, filterByStatus, groupPending, parseRepaymentFilter, pendingNextStep } from './repaymentOrganise';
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

describe('pendingNextStep (plain-language next step; the rules are unchanged)', () => {
  const mk = (id: string, userId: string | null, role: 'admin' | 'member', name = id) => ({ id, userId, role, displayName: name, isGuest: userId === null, status: 'active' }) as never;
  const d = (members: unknown[], status = 'active') => ({ trip: { id: 't', status }, members, formerMembers: [] }) as never;
  const rep = (over: Record<string, unknown>) => ({ id: 'r', status: 'pending', fromMemberId: 'a', toMemberId: 'g', createdBy: 'a', ...over }) as never;
  it('is null unless pending', () => {
    expect(pendingNextStep(d([mk('a', 'ua', 'admin')]), 'ua', rep({ status: 'confirmed' }))).toBeNull();
  });
  it('registered receiver: the receiver is told to confirm, the payer is told who they wait for', () => {
    const det = d([mk('a', 'ua', 'admin', 'Asha'), mk('b', 'ub', 'member', 'Ravi')]);
    const r = rep({ fromMemberId: 'a', toMemberId: 'b', createdBy: 'a' });
    expect(pendingNextStep(det, 'ub', r)?.kind).toBe('you_decide');
    const p = pendingNextStep(det, 'ua', r)!;
    expect(p.kind).toBe('waiting_receiver');
    expect(p.headline).toBe('Waiting for Ravi to confirm');
    expect(p.detail).toContain('you can cancel it');
  });
  it('guest receiver with an independent admin: that admin decides, the recorder is told why they cannot', () => {
    const det = d([mk('a', 'ua', 'admin', 'Asha'), mk('c', 'uc', 'admin', 'Chen'), mk('g', null, 'member', 'Gita')]);
    const r = rep({ fromMemberId: 'a', toMemberId: 'g', createdBy: 'a' });
    expect(pendingNextStep(det, 'uc', r)?.kind).toBe('you_decide');
    const p = pendingNextStep(det, 'ua', r)!;
    expect(p.kind).toBe('waiting_admin');
    expect(p.detail).toContain('Chen');
    expect(p.detail).toContain("can't confirm it");
  });
  it('guest receiver and no independent admin: blocked, steps only for an admin, never pretends it is confirmed', () => {
    const det = d([mk('a', 'ua', 'admin', 'Asha'), mk('b', 'ub', 'member', 'Ravi'), mk('g', null, 'member', 'Gita')]);
    const r = rep({ fromMemberId: 'a', toMemberId: 'g', createdBy: 'a' });
    const admin = pendingNextStep(det, 'ua', r)!;
    expect(admin.kind).toBe('blocked');
    expect(admin.steps.some((s) => s.includes('admin'))).toBe(true);
    expect(admin.steps.some((s) => s.includes('Invite Gita'))).toBe(true);
    expect(admin.showMembersLink).toBe(true);
    expect(admin.detail).toContain('does not change any balance');
    const member = pendingNextStep(det, 'ub', r)!;
    expect(member.kind).toBe('blocked');
    expect(member.steps).toEqual([]);
    expect(member.showMembersLink).toBe(false);
  });
  it('blocked with only the owner and guests: no admin promotion is offered (nobody to promote)', () => {
    const det = d([mk('a', 'ua', 'admin', 'Asha'), mk('g', null, 'member', 'Gita'), mk('h', null, 'member', 'Hari')]);
    const p = pendingNextStep(det, 'ua', rep({ fromMemberId: 'h', toMemberId: 'g', createdBy: 'a' }))!;
    expect(p.kind).toBe('blocked');
    expect(p.steps.some((s) => s.includes('Make another member'))).toBe(false);
  });
  it('someone involved has left: blocked with no steps', () => {
    const det = d([mk('a', 'ua', 'admin', 'Asha')]);
    expect(pendingNextStep(det, 'ua', rep({ toMemberId: 'gone' }))?.kind).toBe('blocked');
  });
});
