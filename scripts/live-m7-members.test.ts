import { describe, expect, it } from 'vitest';
import { describeLookup, findMember, normalizeMembers } from './live-m7-members';

// The real shape of the list_trip_members answer (migration 20261118300000).
const answer = [
  { member_id: 'm1', user_id: 'u1', display_name: 'Test A', role: 'admin', status: 'active', joined_at: '2026-11-01T00:00:00Z', left_at: null, is_guest: false },
  { member_id: 'm2', user_id: 'u2', display_name: 'Test B', role: 'member', status: 'active', joined_at: '2026-11-01T00:00:00Z', left_at: null, is_guest: false },
  { member_id: 'm3', user_id: 'u3', display_name: 'Test C', role: 'member', status: 'left', joined_at: '2026-11-01T00:00:00Z', left_at: '2026-11-02T00:00:00Z', is_guest: false },
  { member_id: 'm4', user_id: null, display_name: 'Guest', role: 'member', status: 'active', joined_at: '2026-11-01T00:00:00Z', left_at: null, is_guest: true },
];

describe('list_trip_members parsing', () => {
  it('maps the real member_id column to id (the original defect: it looked for "id")', () => {
    const rows = normalizeMembers(answer);
    expect(rows.map((r) => r.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(findMember(rows, 'u1')).toMatchObject({ ok: true, member: { id: 'm1', role: 'admin' } });
  });
  it('tells apart: not listed, listed but not active, and active', () => {
    const rows = normalizeMembers(answer);
    expect(findMember(rows, 'nobody')).toEqual({ ok: false, reason: 'not_listed' });
    expect(findMember(rows, 'u3')).toEqual({ ok: false, reason: 'not_active', status: 'left' });
    expect(findMember(rows, 'u2').ok).toBe(true);
  });
  it('rejects an unexpected shape with a clear message instead of reporting "not a member"', () => {
    expect(() => normalizeMembers(null)).toThrow(/not a list/);
    expect(() => normalizeMembers([{ id: 'x', status: 'active' }])).toThrow(/unexpected shape \(columns: id, status\)/);
  });
  it('messages say what is wrong and never include ids', () => {
    const rows = normalizeMembers(answer);
    expect(describeLookup('Test A', findMember(rows, 'nobody'))).toMatch(/not listed on this trip/);
    expect(describeLookup('Test C', findMember(rows, 'u3'))).toMatch(/"left", not active/);
    expect(describeLookup('Test B', findMember(rows, 'u2'), true)).toMatch(/not an admin/);
    expect(describeLookup('Test A', findMember(rows, 'u1'), true)).toBeNull();
    expect(JSON.stringify(describeLookup('Test A', findMember(rows, 'nobody')))).not.toMatch(/u1|m1/);
  });
});

import { judgeDoubleConfirm } from './live-m7-members';
describe('two simultaneous confirmations by the same person (race 2)', () => {
  const changed = { error: null, data: [{ repayment_id: 'r', version: 2, status: 'confirmed', changed: true }] };
  const repeat = { error: null, data: [{ repayment_id: 'r', version: 2, status: 'confirmed', changed: false }] };
  it('one real change plus one safe repeat (the approved idempotent behaviour) passes', () => {
    expect(judgeDoubleConfirm(changed, repeat)).toEqual({ oneChanged: true, otherHarmless: true, changedCount: 1 });
    expect(judgeDoubleConfirm(repeat, changed)).toMatchObject({ oneChanged: true, otherHarmless: true });
  });
  it('one real change plus a state or version refusal passes', () => {
    expect(judgeDoubleConfirm(changed, { error: { message: 'version_conflict' }, data: null })).toMatchObject({ oneChanged: true, otherHarmless: true });
    expect(judgeDoubleConfirm({ error: { message: 'repayment_not_pending' }, data: null }, changed)).toMatchObject({ oneChanged: true, otherHarmless: true });
  });
  it('two real changes (a genuine double confirmation) fails', () => {
    expect(judgeDoubleConfirm(changed, changed)).toMatchObject({ oneChanged: false, changedCount: 2 });
  });
  it('no change at all, or an unrelated error, fails', () => {
    expect(judgeDoubleConfirm(repeat, repeat).oneChanged).toBe(false);
    expect(judgeDoubleConfirm(changed, { error: { message: 'not_allowed' }, data: null }).otherHarmless).toBe(false);
    expect(judgeDoubleConfirm(changed, { error: null, data: [] }).otherHarmless).toBe(false);
  });
});
