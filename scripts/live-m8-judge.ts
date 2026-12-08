/**
 * Pure logic for the M8 live attestation races: response parsers, evidence judging and fixture validation. No network and no Supabase client:
 * the live script gathers the evidence, this file decides. It is unit-tested locally (live-m8-judge.test.ts).
 *
 * Fixture (every case, on its OWN fresh trip): Test A (owner) paid 1,200.00 shared equally by A and the guest G.
 *   Start nets: A +600.00, G -600.00 (paise 60000 / -60000).
 * Races (the two calls are started together from two independent signed-in clients of Test A):
 *   attest_join   A attests G -> A 400.00        versus   A approves Test B's join request
 *   attest_claim  A attests G -> A 400.00        versus   A approves Test C's request to claim guest G
 *   undo_join     A undoes the attested 400.00   versus   A approves Test B's join request   (the attestation is made BEFORE the race)
 * Either order is legitimate. A state that matches neither order, a malformed answer, or evidence that could not be read, is a failure.
 *
 * Schema facts checked against the migrations: repayments(id, from_member_id, to_member_id, amount_minor, status, created_by, decided_by, version,
 * confirmation_basis); repayment_reversals(id, repayment_id, status, requested_by, requested_for, decided_by, version, owner_applied);
 * repayment_events(id bigint identity primary key, repayment_id, reversal_id, action, actor_member_id, represented_member_id, reason);
 * trip_member_balances(member_id, ..., net_minor) returns one row per trip_members row (any status).
 */
export type RaceKind = 'attest_join' | 'attest_claim' | 'undo_join';

export const FIXTURE = { expensePaise: 120000, attestedPaise: 40000, startA: 60000, startG: -60000, afterAttestA: 20000, afterAttestG: -20000 } as const;

export interface Reply {
  error: { message: string } | null;
  data: unknown;
}

// ---------------------------------------------------------------------------------------------------------------------
// Parsers: a failed read is an Error (never "no rows"); a malformed row is an Error; only a valid empty list means "absent".
const fail = (label: string, why: string): never => {
  throw new Error(`${label}: ${why}`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (label: string, r: Record<string, unknown>, k: string): string => (typeof r[k] === 'string' ? (r[k] as string) : fail(label, `column "${k}" is missing or not text`));
const strOrNull = (label: string, r: Record<string, unknown>, k: string): string | null => (r[k] === null ? null : str(label, r, k));
const int = (label: string, r: Record<string, unknown>, k: string): number => {
  const v = r[k];
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : fail(label, `column "${k}" is missing or not a whole number`);
};
const bool = (label: string, r: Record<string, unknown>, k: string): boolean => (typeof r[k] === 'boolean' ? (r[k] as boolean) : fail(label, `column "${k}" is missing or not true/false`));

/** Turns one Supabase answer into rows, or throws when the read failed or is not a list. */
export function rowsOf(label: string, res: Reply): Record<string, unknown>[] {
  if (res.error) return fail(label, `the read failed (${res.error.message})`);
  if (!Array.isArray(res.data)) return fail(label, 'the answer is not a list');
  return res.data.map((r, i) => (isObj(r) ? r : fail(label, `row ${i} is not an object`)));
}

export interface RepaymentRow { id: string; from: string; to: string; amountMinor: number; status: string; createdBy: string; decidedBy: string | null; version: number; basis: string }
export interface ReversalRow { id: string; repaymentId: string; status: string; requestedBy: string; requestedFor: string; decidedBy: string | null; version: number; ownerApplied: boolean }
export interface EventRow { id: number; repaymentId: string; reversalId: string | null; action: string; actor: string; represented: string; reason: string | null }
export interface BalanceRow { memberId: string; netMinor: number }
export interface MemberObs { id: string; userId: string | null; status: string; role: string }

export const parseRepayments = (res: Reply): RepaymentRow[] =>
  rowsOf('repayments', res).map((r) => ({ id: str('repayments', r, 'id'), from: str('repayments', r, 'from_member_id'), to: str('repayments', r, 'to_member_id'), amountMinor: int('repayments', r, 'amount_minor'), status: str('repayments', r, 'status'), createdBy: str('repayments', r, 'created_by'), decidedBy: strOrNull('repayments', r, 'decided_by'), version: int('repayments', r, 'version'), basis: str('repayments', r, 'confirmation_basis') }));
export const parseReversals = (res: Reply): ReversalRow[] =>
  rowsOf('repayment_reversals', res).map((r) => ({ id: str('reversals', r, 'id'), repaymentId: str('reversals', r, 'repayment_id'), status: str('reversals', r, 'status'), requestedBy: str('reversals', r, 'requested_by'), requestedFor: str('reversals', r, 'requested_for'), decidedBy: strOrNull('reversals', r, 'decided_by'), version: int('reversals', r, 'version'), ownerApplied: bool('reversals', r, 'owner_applied') }));
export const parseEvents = (res: Reply): EventRow[] =>
  rowsOf('repayment_events', res).map((r) => ({ id: int('events', r, 'id'), repaymentId: str('events', r, 'repayment_id'), reversalId: strOrNull('events', r, 'reversal_id'), action: str('events', r, 'action'), actor: str('events', r, 'actor_member_id'), represented: str('events', r, 'represented_member_id'), reason: strOrNull('events', r, 'reason') }));
export const parseBalances = (res: Reply): BalanceRow[] =>
  rowsOf('trip_member_balances', res).map((r) => ({ memberId: str('balances', r, 'member_id'), netMinor: int('balances', r, 'net_minor') }));
export const parseMembers = (res: Reply): MemberObs[] =>
  rowsOf('list_trip_members', res).map((r) => ({ id: str('members', r, 'member_id'), userId: strOrNull('members', r, 'user_id'), status: str('members', r, 'status'), role: str('members', r, 'role') }));

/** The exact answers the functions are contracted to give. A different shape or value is an Error, never "probably fine". */
export function attestAnswer(res: Reply, repaymentId: string): { ok: true } | { ok: false; refusal: string } {
  if (res.error) return { ok: false, refusal: res.error.message };
  const r = rowsOf('create_attested_repayment', res);
  if (r.length !== 1) return fail('create_attested_repayment', `expected exactly one row, got ${r.length}`);
  const row = r[0]!;
  if (str('attest', row, 'repayment_id') !== repaymentId || int('attest', row, 'version') !== 2 || str('attest', row, 'status') !== 'confirmed' || bool('attest', row, 'created') !== true) {
    return fail('create_attested_repayment', 'the answer is not (this repayment, version 2, confirmed, created)');
  }
  return { ok: true };
}
export function undoAnswer(res: Reply, reversalId: string): { ok: true } | { ok: false; refusal: string } {
  if (res.error) return { ok: false, refusal: res.error.message };
  const r = rowsOf('reverse_attested_repayment', res);
  if (r.length !== 1) return fail('reverse_attested_repayment', `expected exactly one row, got ${r.length}`);
  const row = r[0]!;
  if (str('undo', row, 'reversal_id') !== reversalId || int('undo', row, 'version') !== 2 || str('undo', row, 'status') !== 'applied' || bool('undo', row, 'created') !== true) {
    return fail('reverse_attested_repayment', 'the answer is not (this reversal, version 2, applied, created)');
  }
  return { ok: true };
}
/** decide_join_request answers (request_id, outcome, member_id); an approval must be outcome "approved" with the member id. */
export function joinAnswer(res: Reply, requestId: string): { ok: true; memberId: string } {
  if (res.error) return fail('decide_join_request', `refused (${res.error.message})`);
  const r = rowsOf('decide_join_request', res);
  if (r.length !== 1) return fail('decide_join_request', `expected exactly one row, got ${r.length}`);
  const row = r[0]!;
  if (str('join', row, 'request_id') !== requestId || str('join', row, 'outcome') !== 'approved') return fail('decide_join_request', `outcome is "${String(row.outcome)}", not approved`);
  return { ok: true, memberId: str('join', row, 'member_id') };
}

// ---------------------------------------------------------------------------------------------------------------------
export interface Evidence {
  kind: RaceKind;
  ids: { A: string; G: string; userA: string; userB: string; userC: string; repaymentId: string; reversalId: string; requestId: string };
  owner: Reply;
  join: Reply;
  repayments: RepaymentRow[];
  reversals: ReversalRow[];
  events: EventRow[];
  balances: BalanceRow[];
  members: MemberObs[];
  markerRows: number;
}
export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export function orderOf(kind: RaceKind, owner: Reply, repaymentId: string, reversalId: string): 'owner_first' | 'join_first' | 'unexpected' {
  const a = kind === 'undo_join' ? undoAnswer(owner, reversalId) : attestAnswer(owner, repaymentId);
  if (a.ok) return 'owner_first';
  return /attestation_not_available/.test(a.refusal) ? 'join_first' : 'unexpected';
}

export function judgeRace(e: Evidence): Check[] {
  const out: Check[] = [];
  const add = (name: string, ok: boolean, detail = '') => out.push({ name: `${e.kind}: ${name}`, ok, ...(detail && !ok ? { detail } : {}) });
  const { A, G, userB, userC } = e.ids;
  const joinerUser = e.kind === 'attest_claim' ? userC : userB;

  let order: 'owner_first' | 'join_first' | 'unexpected' = 'unexpected';
  let joined: { memberId: string } | null = null;
  try {
    order = orderOf(e.kind, e.owner, e.ids.repaymentId, e.ids.reversalId);
    add('the owner call gave its exact contracted answer or the designed refusal attestation_not_available', order !== 'unexpected', e.owner.error?.message ?? '');
  } catch (err) {
    add('the owner call gave its exact contracted answer or the designed refusal attestation_not_available', false, (err as Error).message);
  }
  try {
    joined = joinAnswer(e.join, e.ids.requestId);
    add('the join/claim approval answered exactly (this request, approved)', true);
  } catch (err) {
    add('the join/claim approval answered exactly (this request, approved)', false, (err as Error).message);
  }

  // ---- membership
  const byId = new Map(e.members.map((m) => [m.id, m]));
  const holders = e.members.filter((m) => m.status === 'active' && m.userId !== null);
  const joinerRow = e.members.find((m) => m.userId === joinerUser);
  add('Test A is still an active admin with their own member id', byId.get(A)?.userId === e.ids.userA && byId.get(A)?.status === 'active' && byId.get(A)?.role === 'admin');
  add('the guest member G exists and was never removed', byId.has(G) && byId.get(G)!.status === 'active');
  add('there are exactly two active account holders', holders.length === 2, `holders ${holders.length}`);
  if (e.kind === 'attest_claim') {
    add('the claim kept the guest identity: G now belongs to Test C, no new member was created', byId.get(G)?.userId === userC && e.members.length === 2, JSON.stringify({ g: byId.get(G)?.userId === userC, n: e.members.length }));
    add('the approval returned the guest member id G', joined?.memberId === G, String(joined?.memberId));
  } else {
    add('Test B is a new active member (not A, not G) and the guest G is still a guest', !!joinerRow && joinerRow.status === 'active' && joinerRow.id !== A && joinerRow.id !== G && byId.get(G)?.userId === null && e.members.length === 3, JSON.stringify({ n: e.members.length }));
    add('the approval returned the new member id of Test B', !!joinerRow && joined?.memberId === joinerRow.id, String(joined?.memberId));
  }
  add('the permanent collaborative marker exists exactly once', e.markerRows === 1, `rows ${e.markerRows}`);

  // ---- balances
  const net = new Map<string, number>();
  let dup = false;
  for (const b of e.balances) {
    if (net.has(b.memberId)) dup = true;
    net.set(b.memberId, b.netMinor);
  }
  add('one balance row per member, none missing or duplicated', !dup && e.balances.length === e.members.length && e.members.every((m) => net.has(m.id)), `${e.balances.length} rows for ${e.members.length} members`);
  add('the nets of EVERY returned member sum to zero', e.balances.reduce((s, b) => s + b.netMinor, 0) === 0, JSON.stringify(e.balances.map((b) => b.netMinor)));
  const others = e.balances.filter((b) => b.memberId !== A && b.memberId !== G);
  add('nobody except A and G has a balance (the joiner paid and shared nothing)', others.every((b) => b.netMinor === 0), JSON.stringify(others));
  const nA = net.get(A);
  const nG = net.get(G);

  // ---- stored rows, per order
  const rep = e.repayments;
  const rev = e.reversals;
  const evs = e.events;
  const idsIncreasing = evs.every((x, i) => i === 0 || x.id > evs[i - 1]!.id);
  add('events are in strictly increasing primary-key order and all belong to the expected repayment', idsIncreasing && evs.every((x) => x.repaymentId === e.ids.repaymentId), JSON.stringify(evs.map((x) => x.id)));

  const repOk = (r: RepaymentRow) =>
    r.id === e.ids.repaymentId && r.from === G && r.to === A && r.amountMinor === FIXTURE.attestedPaise && r.status === 'confirmed' && r.version === 2 && r.basis === 'owner_attested' && r.createdBy === A && r.decidedBy === A;
  const seq = (...a: string[]) => JSON.stringify(evs.map((x) => x.action)) === JSON.stringify(a);
  const actorsOk = (...rep2: [string, string][]) => evs.length === rep2.length && evs.every((x, i) => x.actor === A && x.represented === rep2[i]![1] && x.action === rep2[i]![0]);

  if (e.kind === 'attest_join' || e.kind === 'attest_claim') {
    add('no reversal exists', rev.length === 0, JSON.stringify(rev));
    if (order === 'owner_first') {
      add('exactly one repayment: G to A, 400.00, confirmed, version 2, basis owner_attested, created and decided by A', rep.length === 1 && repOk(rep[0]!), JSON.stringify(rep));
      add('events are exactly create (represented G) then attest (represented A, reason owner_attested), actor A', seq('repayment.create', 'repayment.attest') && actorsOk(['repayment.create', G], ['repayment.attest', A]) && evs[1]!.reason === 'owner_attested', JSON.stringify(evs));
      add('nets A +200.00, G -200.00', nA === FIXTURE.afterAttestA && nG === FIXTURE.afterAttestG, JSON.stringify([nA, nG]));
      add('the attestation provenance is unchanged after the membership change (still owner_attested, still created by A)', rep.length === 1 && rep[0]!.basis === 'owner_attested' && rep[0]!.createdBy === A);
    } else if (order === 'join_first') {
      add('no repayment and no event was written', rep.length === 0 && evs.length === 0, JSON.stringify({ r: rep.length, e: evs.length }));
      add('nets unchanged A +600.00, G -600.00', nA === FIXTURE.startA && nG === FIXTURE.startG, JSON.stringify([nA, nG]));
    }
  } else if (order !== 'unexpected') {
    add('exactly one repayment exists (the attestation made before the race) and it keeps basis owner_attested, creator A, version 2', rep.length === 1 && repOk(rep[0]!), JSON.stringify(rep));
    if (order === 'owner_first') {
      add('exactly one reversal: applied, version 2, owner_applied, requested by A for G, decided by A', rev.length === 1 && rev[0]!.id === e.ids.reversalId && rev[0]!.repaymentId === e.ids.repaymentId && rev[0]!.status === 'applied' && rev[0]!.version === 2 && rev[0]!.ownerApplied && rev[0]!.requestedBy === A && rev[0]!.requestedFor === G && rev[0]!.decidedBy === A, JSON.stringify(rev));
      add('events are exactly create, attest, reversal.request, reversal.owner_apply, all by actor A, each reversal event naming the reversal', seq('repayment.create', 'repayment.attest', 'reversal.request', 'reversal.owner_apply') && actorsOk(['repayment.create', G], ['repayment.attest', A], ['reversal.request', G], ['reversal.owner_apply', G]) && evs[2]!.reversalId === e.ids.reversalId && evs[3]!.reversalId === e.ids.reversalId, JSON.stringify(evs));
      add('nets back to A +600.00, G -600.00', nA === FIXTURE.startA && nG === FIXTURE.startG, JSON.stringify([nA, nG]));
    } else {
      add('no reversal was written; the repayment stays confirmed', rev.length === 0, JSON.stringify(rev));
      add('events are exactly create then attest', seq('repayment.create', 'repayment.attest') && actorsOk(['repayment.create', G], ['repayment.attest', A]), JSON.stringify(evs));
      add('nets stay A +200.00, G -200.00 (the owner can no longer undo alone)', nA === FIXTURE.afterAttestA && nG === FIXTURE.afterAttestG, JSON.stringify([nA, nG]));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
export function assertDistinctAccounts(ids: { A: string; B: string; C: string }): void {
  if (new Set([ids.A, ids.B, ids.C]).size !== 3) throw new Error('Refused: Test A, Test B and Test C must be three different accounts');
}

export interface StartFacts {
  name: string;
  createdByTestA: boolean;
  members: { userId: string | null; status: string; role: string }[];
  expenseCount: number;
  repaymentCount: number;
  markerRows: number;
  archived: boolean;
}
/** Refuses anything but a fresh, empty, owner-only, never-collaborative disposable trip. Returns the reason, or null when it is fine. */
export function validateStart(f: StartFacts): string | null {
  if (!/^ZZ Test M8\b/.test(f.name)) return 'the trip name must start with "ZZ Test M8"';
  if (!f.createdByTestA) return 'Test A must have created this trip';
  if (f.archived) return 'the trip is archived';
  if (f.members.length !== 1) return `the trip must have exactly one member (Test A) before the run; it has ${f.members.length}`;
  const m = f.members[0]!;
  if (m.userId === null || m.status !== 'active' || m.role !== 'admin') return 'the only member must be Test A, active, and an admin';
  if (f.expenseCount !== 0 || f.repaymentCount !== 0) return 'the trip must be empty (no expenses, no repayments)';
  if (f.markerRows !== 0) return 'the trip already has the collaborative marker; use a fresh trip';
  return null;
}
