import { describe, expect, it } from 'vitest';
import {
  assertDistinctAccounts,
  attestAnswer,
  joinAnswer,
  judgeRace,
  parseBalances,
  parseEvents,
  parseMembers,
  parseRepayments,
  parseReversals,
  rowsOf,
  undoAnswer,
  validateStart,
  type Evidence,
  type RaceKind,
  type Reply,
  type StartFacts,
} from './live-m8-judge';

const A = 'a-member';
const G = 'g-member';
const J = 'j-member';
const ids = { A, G, userA: 'ua', userB: 'ub', userC: 'uc', repaymentId: 'rep-1', reversalId: 'rev-1', requestId: 'req-1' };
const ok = (row: Record<string, unknown>): Reply => ({ error: null, data: [row] });
const refused: Reply = { error: { message: 'attestation_not_available' }, data: null };
const attestOk = ok({ repayment_id: 'rep-1', version: 2, status: 'confirmed', created: true });
const undoOk = ok({ reversal_id: 'rev-1', version: 2, status: 'applied', created: true });
const failedNames = (e: Evidence) => judgeRace(e).filter((c) => !c.ok).map((c) => c.name);

const repayment = { id: 'rep-1', from: G, to: A, amountMinor: 40000, status: 'confirmed', createdBy: A, decidedBy: A, version: 2, basis: 'owner_attested' };
const reversal = { id: 'rev-1', repaymentId: 'rep-1', status: 'applied', requestedBy: A, requestedFor: G, decidedBy: A, version: 2, ownerApplied: true };
const ev = (id: number, action: string, represented: string, extra: Partial<{ reversalId: string | null; reason: string | null }> = {}) => ({ id, repaymentId: 'rep-1', reversalId: null, action, actor: A, represented, reason: null, ...extra });
const create = ev(10, 'repayment.create', G);
const attest = ev(11, 'repayment.attest', A, { reason: 'owner_attested' });
const request = ev(12, 'reversal.request', G, { reversalId: 'rev-1', reason: 'ZZ race undo' });
const apply = ev(13, 'reversal.owner_apply', G, { reversalId: 'rev-1', reason: 'owner_attested' });

const membersFor = (kind: RaceKind) =>
  kind === 'attest_claim'
    ? [{ id: A, userId: 'ua', status: 'active', role: 'admin' }, { id: G, userId: 'uc', status: 'active', role: 'member' }]
    : [{ id: A, userId: 'ua', status: 'active', role: 'admin' }, { id: G, userId: null, status: 'active', role: 'member' }, { id: J, userId: 'ub', status: 'active', role: 'member' }];
const bal = (kind: RaceKind, a: number, g: number) => [{ memberId: A, netMinor: a }, { memberId: G, netMinor: g }, ...(kind === 'attest_claim' ? [] : [{ memberId: J, netMinor: 0 }])];
const joinOk = (kind: RaceKind) => ok({ request_id: 'req-1', outcome: 'approved', member_id: kind === 'attest_claim' ? G : J });

function good(kind: RaceKind, order: 'owner_first' | 'join_first'): Evidence {
  const base = { kind, ids, join: joinOk(kind), members: membersFor(kind), markerRows: 1 };
  if (kind === 'undo_join') {
    return order === 'owner_first'
      ? { ...base, owner: undoOk, repayments: [repayment], reversals: [reversal], events: [create, attest, request, apply], balances: bal(kind, 60000, -60000) }
      : { ...base, owner: refused, repayments: [repayment], reversals: [], events: [create, attest], balances: bal(kind, 20000, -20000) };
  }
  return order === 'owner_first'
    ? { ...base, owner: attestOk, repayments: [repayment], reversals: [], events: [create, attest], balances: bal(kind, 20000, -20000) }
    : { ...base, owner: refused, repayments: [], reversals: [], events: [], balances: bal(kind, 60000, -60000) };
}

describe('every legitimate outcome passes with nothing flagged', () => {
  for (const kind of ['attest_join', 'attest_claim', 'undo_join'] as const) {
    for (const order of ['owner_first', 'join_first'] as const) {
      it(`${kind}, ${order}`, () => expect(failedNames(good(kind, order))).toEqual([]));
    }
  }
});

describe('inconsistent stored states are rejected', () => {
  const bad = (e: Evidence) => expect(failedNames(e).length).toBeGreaterThan(0);
  it('attested but balances unmoved', () => bad({ ...good('attest_join', 'owner_first'), balances: bal('attest_join', 60000, -60000) }));
  it('refused but a repayment row exists', () => bad({ ...good('attest_join', 'join_first'), repayments: [repayment] }));
  it('a missing marker, or two', () => {
    bad({ ...good('attest_join', 'owner_first'), markerRows: 0 });
    bad({ ...good('attest_join', 'owner_first'), markerRows: 2 });
  });
  it('nets that do not sum to zero across ALL returned members (even when A and G look right)', () => {
    const e = good('attest_join', 'owner_first');
    bad({ ...e, balances: [...e.balances.slice(0, 2), { memberId: J, netMinor: 7 }] });
  });
  it('a missing or duplicated balance row', () => {
    const e = good('attest_join', 'owner_first');
    bad({ ...e, balances: e.balances.slice(0, 2) });
    bad({ ...e, balances: [...e.balances, e.balances[0]!] });
  });
  it('wrong provenance, creator, amount, version or decider', () => {
    for (const patch of [{ basis: 'counterparty' }, { createdBy: G }, { amountMinor: 1 }, { version: 3 }, { decidedBy: G }, { from: A, to: G }]) {
      bad({ ...good('attest_join', 'owner_first'), repayments: [{ ...repayment, ...patch }] });
    }
  });
  it('an extra repayment or reversal row', () => {
    bad({ ...good('attest_join', 'owner_first'), repayments: [repayment, { ...repayment, id: 'x' }] });
    bad({ ...good('attest_join', 'owner_first'), reversals: [reversal] });
  });
  it('events out of order, wrong actor, wrong represented member, wrong reason, or a duplicate', () => {
    const e = good('attest_join', 'owner_first');
    bad({ ...e, events: [attest, create] });
    bad({ ...e, events: [create, { ...attest, actor: G }] });
    bad({ ...e, events: [{ ...create, represented: A }, attest] });
    bad({ ...e, events: [create, { ...attest, reason: null }] });
    bad({ ...e, events: [create, attest, attest] });
  });
  it('the claim lost the guest identity (a new member was created instead), or G did not become Test C', () => {
    const c = good('attest_claim', 'owner_first');
    bad({ ...c, members: [c.members[0]!, { ...c.members[1]!, userId: null }, { id: 'new', userId: 'uc', status: 'active', role: 'member' }] });
    bad({ ...c, members: [c.members[0]!, { ...c.members[1]!, userId: 'ub' }] });
    bad({ ...c, join: ok({ request_id: 'req-1', outcome: 'approved', member_id: 'someone-else' }) });
  });
  it('the joiner is missing, a guest was converted, or a second account holder is absent', () => {
    const j = good('attest_join', 'owner_first');
    bad({ ...j, members: j.members.slice(0, 2) });
    bad({ ...j, members: [j.members[0]!, { ...j.members[1]!, userId: 'ub' }, j.members[2]!] });
  });
  it('undo cases: reversal not applied, not owner_applied, wrong actor, wrong balances, wrong events', () => {
    const u = good('undo_join', 'owner_first');
    bad({ ...u, reversals: [{ ...reversal, status: 'requested' }] });
    bad({ ...u, reversals: [{ ...reversal, ownerApplied: false }] });
    bad({ ...u, reversals: [{ ...reversal, decidedBy: G }] });
    bad({ ...u, balances: bal('undo_join', 20000, -20000) });
    bad({ ...u, events: [create, attest, request] });
    const l = good('undo_join', 'join_first');
    bad({ ...l, reversals: [reversal] });
    bad({ ...l, repayments: [{ ...repayment, basis: 'counterparty' }] });
  });
  it('an unexpected error from the owner call, or a failed or non-approved join', () => {
    bad({ ...good('attest_join', 'owner_first'), owner: { error: { message: 'boom' }, data: null } });
    bad({ ...good('attest_join', 'owner_first'), join: { error: { message: 'x' }, data: null } });
    bad({ ...good('attest_join', 'owner_first'), join: ok({ request_id: 'req-1', outcome: 'already_decided', member_id: J }) });
  });
  it('a malformed owner success (wrong version, status or repayment id) is not treated as a mutation', () => {
    for (const row of [{ repayment_id: 'rep-1', version: 1, status: 'confirmed', created: true }, { repayment_id: 'other', version: 2, status: 'confirmed', created: true }, { repayment_id: 'rep-1', version: 2, status: 'pending', created: true }, { repayment_id: 'rep-1', version: 2, status: 'confirmed', created: false }]) {
      bad({ ...good('attest_join', 'owner_first'), owner: ok(row) });
    }
  });
});

describe('failed or malformed reads are errors, never "no rows"', () => {
  it('a failed read throws', () => {
    expect(() => parseRepayments({ error: { message: 'permission denied' }, data: null })).toThrow(/read failed/);
    expect(() => parseEvents({ error: { message: 'x' }, data: [] })).toThrow(/read failed/);
  });
  it('a non-list answer throws (null is not an empty list)', () => {
    expect(() => parseReversals({ error: null, data: null })).toThrow(/not a list/);
    expect(() => parseBalances({ error: null, data: { a: 1 } })).toThrow(/not a list/);
  });
  it('a valid empty list is an absent record', () => {
    expect(parseRepayments({ error: null, data: [] })).toEqual([]);
    expect(parseEvents({ error: null, data: [] })).toEqual([]);
  });
  it('rows with missing or mistyped columns throw', () => {
    expect(() => parseRepayments({ error: null, data: [{ id: 'x' }] })).toThrow(/missing/);
    expect(() => parseEvents({ error: null, data: [{ id: 'not a number', repayment_id: 'r', reversal_id: null, action: 'a', actor_member_id: 'x', represented_member_id: 'y', reason: null }] })).toThrow(/whole number/);
    expect(() => parseBalances({ error: null, data: [{ member_id: 'm', net_minor: 1.5 }] })).toThrow(/whole number/);
    expect(() => parseMembers({ error: null, data: [{ member_id: 'm', user_id: 5, status: 's', role: 'r' }] })).toThrow(/not text/);
    expect(() => rowsOf('x', { error: null, data: [1] })).toThrow(/not an object/);
  });
  it('parses numeric strings (bigint columns) and real rows', () => {
    expect(parseBalances({ error: null, data: [{ member_id: 'm', net_minor: '60000' }] })).toEqual([{ memberId: 'm', netMinor: 60000 }]);
    expect(parseMembers({ error: null, data: [{ member_id: 'm', user_id: null, status: 'active', role: 'member' }] })).toEqual([{ id: 'm', userId: null, status: 'active', role: 'member' }]);
  });
  it('strict answer contracts', () => {
    expect(attestAnswer(attestOk, 'rep-1')).toEqual({ ok: true });
    expect(attestAnswer(refused, 'rep-1')).toEqual({ ok: false, refusal: 'attestation_not_available' });
    expect(() => attestAnswer({ error: null, data: [] }, 'rep-1')).toThrow(/exactly one row/);
    expect(undoAnswer(undoOk, 'rev-1')).toEqual({ ok: true });
    expect(() => undoAnswer(ok({ reversal_id: 'rev-1', version: 2, status: 'requested', created: true }), 'rev-1')).toThrow(/not \(this reversal/);
    expect(joinAnswer(joinOk('attest_join'), 'req-1')).toEqual({ ok: true, memberId: J });
    expect(() => joinAnswer({ error: { message: 'no' }, data: null }, 'req-1')).toThrow(/refused/);
  });
});

describe('accounts and fixture validation', () => {
  it('Test A, B and C must be three different accounts', () => {
    expect(() => assertDistinctAccounts({ A: '1', B: '2', C: '3' })).not.toThrow();
    expect(() => assertDistinctAccounts({ A: '1', B: '1', C: '3' })).toThrow(/different/);
    expect(() => assertDistinctAccounts({ A: '1', B: '2', C: '2' })).toThrow(/different/);
  });
  const good2: StartFacts = { name: 'ZZ Test M8 race 1', createdByTestA: true, members: [{ userId: 'u', status: 'active', role: 'admin' }], expenseCount: 0, repaymentCount: 0, markerRows: 0, archived: false };
  it('accepts only a fresh owner-only disposable trip', () => {
    expect(validateStart(good2)).toBeNull();
    expect(validateStart({ ...good2, name: 'Goa trip' })).toMatch(/ZZ Test M8/);
    expect(validateStart({ ...good2, name: 'ZZ Test M7 race' })).toMatch(/ZZ Test M8/);
    expect(validateStart({ ...good2, createdByTestA: false })).toMatch(/created/);
    expect(validateStart({ ...good2, members: [...good2.members, { userId: null, status: 'active', role: 'member' }] })).toMatch(/exactly one/);
    expect(validateStart({ ...good2, expenseCount: 1 })).toMatch(/empty/);
    expect(validateStart({ ...good2, markerRows: 1 })).toMatch(/marker/);
    expect(validateStart({ ...good2, archived: true })).toMatch(/archived/);
  });
});
