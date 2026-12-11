import { computeBalances } from '../packages/core/src/index';

/**
 * A fake of the repayment part of the database for the browser checks (M7 Checkpoint 4). It mirrors the rules of migration #12 closely
 * enough to test the screens: who may record, confirm, reject and cancel (R1 to R3), who may request, answer, withdraw, remind, propose and
 * approve (R4a, R4b, the Participant rule, the 14-day override), capacity and reservations, versions, idempotent retries, the append-only
 * history, and balances that include ONLY confirmed, unreversed repayments. Fictional data only. The real rules live in the database;
 * this exists so the app's behaviour against those rules can be exercised without a live project.
 */

export interface RepaymentFakeState {
  repayments: Record<string, any>[];
  reversals: Record<string, any>[];
  events: Record<string, any>[];
  eventSeq: number;
  /** Move the fake database clock (milliseconds) so waiting periods can be tested without waiting. */
  clockOffsetMs: number;
  /** Make every repayment call answer with this fake database error (or `network` to drop the connection). */
  fail: null | string;
  /** Delay, in ms, before the repayment functions answer (to test the busy state and double taps). */
  slowMs: number;
  /** When true, the NEXT successful write is saved but its answer is lost (the connection drops): the outcome is unknown to the app. */
  lostReply: boolean;
  /** Every read of a repayment table, with the first row each page asked for (to prove the reads are paged). */
  readLog: { table: string; from: number }[];
  /** When set, any repayment-table page that starts at or after this row number fails with a dropped connection. */
  failPageFrom: number | null;
  /** Trips that have EVER had two people with accounts. Permanent, like the database marker. */
  collaborated: Set<string>;
}

export const newRepaymentFake = (): RepaymentFakeState => ({ repayments: [], reversals: [], events: [], eventSeq: 0, clockOffsetMs: 0, fail: null, slowMs: 0, lostReply: false, readLog: [], failPageFrom: null, collaborated: new Set<string>() });

export const REPAYMENT_FNS = ['create_repayment', 'confirm_repayment', 'reject_repayment', 'cancel_repayment', 'request_reversal', 'respond_reversal', 'withdraw_reversal', 'remind_reversal', 'propose_override', 'decide_override', 'create_attested_repayment', 'reverse_attested_repayment'];
export const REPAYMENT_TABLES = ['repayments', 'repayment_reversals', 'repayment_events'];

type Reply = { status: number; body: unknown; headers?: Record<string, string> } | { abort: true };
const DAY = 86_400_000;
const HOUR = 3_600_000;
const err = (message: string, details: string | null = null): Reply => ({ status: 400, body: { code: 'P0001', message, details, hint: null } });
const ok = (body: unknown): Reply => ({ status: 200, body });

const TABLE_COLUMNS: Record<string, string[]> = {
  repayments: ['id', 'trip_id', 'from_member_id', 'to_member_id', 'amount_minor', 'method', 'note', 'status', 'created_by', 'created_at', 'decided_by', 'decided_at', 'decision_note', 'confirmation_basis', 'version'],
  repayment_reversals: ['id', 'trip_id', 'repayment_id', 'status', 'requested_by', 'requested_for', 'requested_at', 'reason', 'override_proposed_by', 'override_category', 'override_reason', 'override_proposed_at', 'decided_by', 'decided_at', 'decision_note', 'is_override', 'owner_applied', 'version'],
  repayment_events: ['id', 'repayment_id', 'reversal_id', 'action', 'from_status', 'to_status', 'actor_member_id', 'represented_member_id', 'reason', 'acted_at'],
};

interface Member { id: string; user_id: string | null; role: string; status: string }
interface Ctx {
  state: RepaymentFakeState;
  trip: Record<string, any>;
  members: Member[];
  me: Member;
  expenses: Record<string, any>[];
  now: () => number;
  iso: () => string;
}

const isGuest = (m: Member | undefined) => !!m && m.user_id === null;
const isAdmin = (m: Member | undefined) => !!m && m.role === 'admin';

/** Confirmed, unreversed repayments move balances; nothing else does. */
export function ledgerNets(ctx: Pick<Ctx, 'state' | 'trip' | 'members' | 'expenses'>): Map<string, { paid: number; share: number; sent: number; received: number; net: number }> {
  const live = ctx.expenses.filter((e) => e.tripId === ctx.trip.id && !e.deleted_at && e.scope !== 'personal'); // private expenses never enter a shared balance
  const ledger = live.map((e) => ({ id: e.id, payers: e.payers.map((p: any) => ({ memberId: p.member_id, paidMinor: p.paid_minor })), splits: e.splits.map((p: any) => ({ memberId: p.member_id, shareMinor: p.share_minor })) }));
  const result = computeBalances(ctx.members.map((m) => m.id), ledger, []);
  const out = new Map<string, { paid: number; share: number; sent: number; received: number; net: number }>();
  for (const b of result) out.set(b.memberId, { paid: b.paidMinor, share: b.shareMinor, sent: 0, received: 0, net: b.netConfirmedMinor });
  const reversed = new Set(ctx.state.reversals.filter((v) => v.trip_id === ctx.trip.id && v.status === 'applied').map((v) => v.repayment_id));
  for (const r of ctx.state.repayments) {
    if (r.trip_id !== ctx.trip.id || r.status !== 'confirmed' || reversed.has(r.id)) continue;
    const from = out.get(r.from_member_id);
    const to = out.get(r.to_member_id);
    if (!from || !to) continue;
    from.sent += r.amount_minor;
    from.net += r.amount_minor;
    to.received += r.amount_minor;
    to.net -= r.amount_minor;
  }
  return out;
}

export function balanceRowsFor(ctx: Pick<Ctx, 'state' | 'trip' | 'members' | 'expenses'>): Record<string, unknown>[] {
  const nets = ledgerNets(ctx);
  return ctx.members.map((m) => {
    const b = nets.get(m.id)!;
    return { member_id: m.id, paid_minor: b.paid, share_minor: b.share, sent_minor: b.sent, received_minor: b.received, net_minor: b.net };
  });
}

/**
 * Table reads (row-level security: only active members of the trip see anything). Like PostgREST: honours offset and limit, never returns more
 * than 1,000 rows in one response, and reports the exact total when asked. Returns null for anything that is not a repayment table.
 */
export function repaymentTableRead(state: RepaymentFakeState, table: string, params: URLSearchParams, trips: Record<string, any>[], userId: string, prefer = ''): Reply | null {
  if (!REPAYMENT_TABLES.includes(table)) return null;
  if (!params.has('trip_id') && (table === 'repayments' || table === 'repayment_reversals') && (params.get('select') ?? '') === 'trip_id') {
    // Home's batched "which trips have something pending" read: every trip the person is an active member of, trip ids only
    const raw = params.get('status') ?? '';
    const statuses = raw.startsWith('in.(') ? raw.slice(4, -1).split(',') : [raw.replace(/^eq\./, '')];
    const mine = new Set(trips.filter((x) => !x._hidden && ((x._members ?? []) as Member[]).some((m) => m.user_id === userId && m.status === 'active')).map((x) => x.id));
    state.readLog.push({ table: `${table}:pending`, from: 0 });
    const rows = (table === 'repayments' ? state.repayments : state.reversals).filter((r) => mine.has(r.trip_id) && statuses.includes(r.status)).map((r) => ({ trip_id: r.trip_id }));
    return ok(rows);
  }
  const wanted = (params.get('trip_id') ?? '').replace(/^eq\./, '');
  const t = trips.find((x) => x.id === wanted && !x._hidden);
  const meRow = ((t?._members ?? []) as Member[]).find((m) => m.user_id === userId && m.status === 'active');
  const offset = Number(params.get('offset') ?? 0);
  if (!t || !meRow) return ok([]);
  const pick = (row: Record<string, any>) => Object.fromEntries(TABLE_COLUMNS[table]!.map((c) => [c, row[c] ?? null]));
  const desc = (key: string) => (x: Record<string, any>, y: Record<string, any>) => (x[key] !== y[key] ? (x[key] < y[key] ? 1 : -1) : x.id < y.id ? 1 : -1);
  let all: Record<string, any>[];
  if (table === 'repayments') all = state.repayments.filter((r) => r.trip_id === wanted).sort(desc('created_at'));
  else if (table === 'repayment_reversals') all = state.reversals.filter((r) => r.trip_id === wanted).sort(desc('requested_at'));
  else {
    const repaymentId = (params.get('repayment_id') ?? '').replace(/^eq\./, '');
    all = state.events.filter((e) => e.trip_id === wanted && e.repayment_id === repaymentId).sort((x, y) => x.id - y.id);
  }
  state.readLog.push({ table, from: offset });
  if (state.failPageFrom !== null && offset >= state.failPageFrom) return { abort: true };
  const limit = Math.min(Number(params.get('limit') ?? 1000), 1000);
  const slice = all.slice(offset, offset + limit).map(pick);
  const wantsCount = /count=exact/.test(prefer);
  return {
    status: params.has('offset') || params.has('limit') ? (slice.length < all.length ? 206 : 200) : 200,
    body: slice,
    headers: { 'access-control-expose-headers': 'content-range', ...(wantsCount ? { 'content-range': `${slice.length ? `${offset}-${offset + slice.length - 1}` : '*'}/${all.length}` } : {}) },
  };
}

export function repaymentRpc(
  state: RepaymentFakeState,
  fn: string,
  body: any,
  trips: Record<string, any>[],
  expenses: Record<string, any>[],
  userId: string | null,
): Reply {
  if (state.fail === 'network') return { abort: true };
  if (state.fail) return err(state.fail);
  if (userId === null) return { status: 401, body: { code: '42501', message: `permission denied for function ${fn}` } };
  const t = trips.find((x) => x.id === body.p_trip_id && !x._hidden);
  const members = ((t?._members ?? []) as Member[]);
  const me = members.find((m) => m.user_id === userId && m.status === 'active');
  if (!t || !me) return err('trip_not_found');
  const now = () => Date.now() + state.clockOffsetMs;
  const ctx: Ctx = { state, trip: t, members: members.filter((m) => m.status === 'active'), me, expenses, now, iso: () => new Date(now()).toISOString() };
  const archived = t.status === 'archived';
  const event = (action: string, repaymentId: string, reversalId: string | null, from: string | null, to: string | null, represented: string, reason: string | null = null) =>
    state.events.push({ id: ++state.eventSeq, trip_id: t.id, repayment_id: repaymentId, reversal_id: reversalId, action, from_status: from, to_status: to, actor_member_id: me.id, represented_member_id: represented, reason, acted_at: ctx.iso() });
  const active = (id: string) => ctx.members.find((m) => m.id === id);
  const reversalsOf = (repaymentId: string) => state.reversals.filter((v) => v.repayment_id === repaymentId);
  const open = (v: Record<string, any>) => v.status === 'requested' || v.status === 'override_proposed';

  // ---- capacity (section 6.2)
  const capacity = (fromId: string, toId: string, ignoreId: string | null) => {
    const nets = ledgerNets(ctx);
    const debt = Math.max(0, -(nets.get(fromId)?.net ?? 0));
    const credit = Math.max(0, nets.get(toId)?.net ?? 0);
    const pend = state.repayments.filter((r) => r.trip_id === t.id && r.status === 'pending' && r.id !== ignoreId);
    const out = pend.filter((r) => r.from_member_id === fromId).reduce((a, r) => a + r.amount_minor, 0);
    const inc = pend.filter((r) => r.to_member_id === toId).reduce((a, r) => a + r.amount_minor, 0);
    return { max: Math.min(Math.max(0, debt - out), Math.max(0, credit - inc)), debt, credit };
  };
  const exceeds = (max: number) => err('repayment_exceeds_outstanding', `max_minor=${max}`);

  // ---- who may decide or cancel a PENDING repayment (R1 to R3)
  const decideRight = (r: Record<string, any>): 'ok' | 'party_cannot_act' | 'not_allowed' => {
    const receiver = active(r.to_member_id);
    if (!receiver) return 'not_allowed';
    if (!isGuest(receiver)) return me.id === receiver.id ? 'ok' : me.id === r.from_member_id || me.id === r.created_by ? 'party_cannot_act' : 'not_allowed';
    if (!isAdmin(me)) return 'not_allowed';
    return me.id === r.from_member_id || me.id === r.created_by ? 'party_cannot_act' : 'ok';
  };
  const cancelRight = (r: Record<string, any>): { right: 'ok' | 'not_allowed'; represented: string } => {
    if (me.id === r.from_member_id || me.id === r.created_by) return { right: 'ok', represented: me.id === r.created_by && me.id !== r.from_member_id ? r.from_member_id : me.id };
    const payer = active(r.from_member_id);
    const receiver = active(r.to_member_id);
    if (isAdmin(me)) {
      if (isGuest(payer) && me.id !== r.to_member_id) return { right: 'ok', represented: r.from_member_id };
      if (isGuest(receiver) && me.id !== r.from_member_id && me.id !== r.created_by) return { right: 'ok', represented: r.to_member_id };
    }
    return { right: 'not_allowed', represented: me.id };
  };
  const mutate = (r: Record<string, any>) => { r.version += 1; };

  // ---- owner attestation (migration #16): the same rules as the database, evaluated at call time
  const accountHolders = members.filter((m) => m.status === 'active' && m.user_id !== null).length;
  const attestEligible = isAdmin(me) && accountHolders === 1 && !state.collaborated.has(t.id) && !archived;
  if (fn === 'create_attested_repayment') {
    if (!isAdmin(me)) return err('not_admin');
    if (archived) return err('trip_archived');
    if (!attestEligible) return err('attestation_not_available');
    const from = active(body.p_from_member_id);
    const to = active(body.p_to_member_id);
    const note = body.p_note === null || body.p_note === undefined ? null : String(body.p_note).trim();
    const existing = state.repayments.find((r) => r.id === body.p_repayment_id);
    if (existing) {
      const same = existing.trip_id === t.id && existing.confirmation_basis === 'owner_attested' && existing.from_member_id === body.p_from_member_id && existing.to_member_id === body.p_to_member_id && existing.amount_minor === body.p_amount_minor && existing.method === body.p_method && (existing.note ?? null) === (note === '' ? null : note) && existing.created_by === me.id;
      return same ? ok([{ repayment_id: existing.id, version: existing.version, status: existing.status, created: false }]) : err('repayment_id_taken');
    }
    if (!from || !to || from.id === to.id || !Number.isInteger(body.p_amount_minor) || body.p_amount_minor < 1 || !['upi', 'cash', 'bank', 'other'].includes(body.p_method)) return err(!from || !to ? 'member_not_active' : 'invalid_repayment');
    const cap = capacity(from.id, to.id, null);
    if (body.p_amount_minor > cap.max) return exceeds(cap.max);
    const at = ctx.iso();
    const row = { id: body.p_repayment_id, trip_id: t.id, from_member_id: from.id, to_member_id: to.id, amount_minor: body.p_amount_minor, method: body.p_method, note: note === '' ? null : note, status: 'confirmed', created_by: me.id, created_at: at, decided_by: me.id, decided_at: at, decision_note: null, confirmation_basis: 'owner_attested', version: 2 };
    state.repayments.push(row);
    event('repayment.create', row.id, null, null, 'pending', from.id);
    event('repayment.attest', row.id, null, 'pending', 'confirmed', to.id, 'owner_attested');
    return ok([{ repayment_id: row.id, version: 2, status: 'confirmed', created: true }]);
  }
  if (fn === 'reverse_attested_repayment') {
    if (!isAdmin(me)) return err('not_admin');
    if (archived) return err('trip_archived');
    if (!attestEligible) return err('attestation_not_available');
    const r = state.repayments.find((x) => x.id === body.p_repayment_id && x.trip_id === t.id);
    if (!r) return err('repayment_not_found');
    const prior = state.reversals.find((v) => v.id === body.p_reversal_id);
    const reason = String(body.p_reason ?? '').trim();
    if (prior) return prior.repayment_id === r.id && prior.owner_applied && prior.requested_by === me.id && prior.reason === reason ? ok([{ reversal_id: prior.id, version: prior.version, status: prior.status, created: false }]) : err('reversal_id_taken');
    if (reason.length < 1 || reason.length > 200) return err('reversal_reason_required');
    if (r.status !== 'confirmed' || r.confirmation_basis !== 'owner_attested') return err('repayment_not_confirmed');
    if (reversalsOf(r.id).some((v) => v.status === 'applied')) return err('reversal_already_applied');
    if (reversalsOf(r.id).some(open)) return err('reversal_already_open');
    const at = ctx.iso();
    const v = { id: body.p_reversal_id, trip_id: t.id, repayment_id: r.id, status: 'applied', requested_by: me.id, requested_for: r.from_member_id, requested_at: at, reason, override_proposed_by: null, override_category: null, override_reason: null, override_proposed_at: null, decided_by: me.id, decided_at: at, decision_note: null, is_override: false, owner_applied: true, version: 2 };
    state.reversals.push(v);
    state.events.push({ id: ++state.eventSeq, trip_id: t.id, repayment_id: r.id, reversal_id: v.id, action: 'reversal.request', from_status: null, to_status: 'requested', actor_member_id: me.id, represented_member_id: r.from_member_id, reason, acted_at: at });
    state.events.push({ id: ++state.eventSeq, trip_id: t.id, repayment_id: r.id, reversal_id: v.id, action: 'reversal.owner_apply', from_status: 'requested', to_status: 'applied', actor_member_id: me.id, represented_member_id: r.from_member_id, reason: 'owner_attested', acted_at: at });
    return ok([{ reversal_id: v.id, version: 2, status: 'applied', created: true }]);
  }

  if (fn === 'create_repayment') {
    if (archived) return err('trip_archived');
    const from = active(body.p_from_member_id);
    const to = active(body.p_to_member_id);
    if (!from || !to) return err('member_not_active');
    const note = body.p_note === null || body.p_note === undefined ? null : String(body.p_note).trim();
    if (from.id === to.id || !Number.isInteger(body.p_amount_minor) || body.p_amount_minor < 1 || !['upi', 'cash', 'bank', 'other'].includes(body.p_method) || (note !== null && (note.length > 200 || note === ''))) return err('invalid_repayment');
    const existing = state.repayments.find((r) => r.id === body.p_repayment_id);
    if (existing) {
      const same = existing.trip_id === t.id && existing.from_member_id === from.id && existing.to_member_id === to.id && existing.amount_minor === body.p_amount_minor && existing.method === body.p_method && (existing.note ?? null) === note;
      return same ? ok([{ repayment_id: existing.id, version: existing.version, status: existing.status, created: false }]) : err('repayment_id_taken');
    }
    if (from.id !== me.id) {
      if (!isGuest(from) || !isAdmin(me)) return err('not_allowed');
      if (me.id === to.id) return err('party_cannot_act');
    }
    const cap = capacity(from.id, to.id, null);
    if (body.p_amount_minor > cap.max) return exceeds(cap.max);
    const row = { id: body.p_repayment_id, trip_id: t.id, from_member_id: from.id, to_member_id: to.id, amount_minor: body.p_amount_minor, method: body.p_method, note, status: 'pending', created_by: me.id, created_at: ctx.iso(), decided_by: null, decided_at: null, decision_note: null, version: 1 };
    state.repayments.push(row);
    event('repayment.create', row.id, null, null, 'pending', from.id);
    return ok([{ repayment_id: row.id, version: 1, status: 'pending', created: true }]);
  }

  if (['confirm_repayment', 'reject_repayment', 'cancel_repayment'].includes(fn)) {
    const r = state.repayments.find((x) => x.id === body.p_repayment_id && x.trip_id === t.id);
    if (!r) return err('repayment_not_found');
    const target = fn === 'confirm_repayment' ? 'confirmed' : fn === 'reject_repayment' ? 'rejected' : 'cancelled';
    // the same action by the same person, repeated with the version they saw, is a safe "nothing changed"
    if (r.status === target && r.decided_by === me.id && body.p_expected_version === r.version - 1) return ok([{ repayment_id: r.id, version: r.version, status: r.status, changed: false }]);
    if (body.p_expected_version !== r.version) return err('version_conflict');
    if (r.status !== 'pending') return err('repayment_not_pending');
    let represented = me.id;
    if (fn === 'cancel_repayment') {
      const c = cancelRight(r);
      if (c.right !== 'ok') return err('not_allowed');
      represented = c.represented;
    } else {
      const right = decideRight(r);
      if (right !== 'ok') return err(right);
      represented = r.to_member_id;
    }
    if (fn === 'confirm_repayment') {
      const nets = ledgerNets(ctx);
      const debt = Math.max(0, -(nets.get(r.from_member_id)?.net ?? 0));
      const credit = Math.max(0, nets.get(r.to_member_id)?.net ?? 0);
      if (r.amount_minor > debt || r.amount_minor > credit) return exceeds(Math.min(debt, credit));
    }
    const reason = fn === 'reject_repayment' && body.p_reason ? String(body.p_reason).trim() || null : null;
    r.status = target;
    r.decided_by = me.id;
    r.decided_at = ctx.iso();
    r.decision_note = reason;
    mutate(r);
    event(`repayment.${fn.split('_')[0]}`, r.id, null, 'pending', target, represented, reason);
    return ok([{ repayment_id: r.id, version: r.version, status: r.status, changed: true }]);
  }

  if (fn === 'request_reversal') {
    if (archived) return err('trip_archived');
    const r = state.repayments.find((x) => x.id === body.p_repayment_id && x.trip_id === t.id);
    if (!r) return err('repayment_not_found');
    const reason = String(body.p_reason ?? '').trim();
    if (reason === '' || reason.length > 200) return err('reversal_reason_required');
    const rf: string = body.p_requested_for ?? me.id;
    const existing = state.reversals.find((v) => v.id === body.p_reversal_id);
    if (existing) {
      const same = existing.repayment_id === r.id && existing.reason === reason && existing.requested_for === rf && existing.requested_by === me.id;
      return same ? ok([{ reversal_id: existing.id, version: existing.version, status: existing.status, created: false }]) : err('reversal_id_taken');
    }
    if (r.status !== 'confirmed') return err('repayment_not_confirmed');
    if (reversalsOf(r.id).some((v) => v.status === 'applied')) return err('reversal_already_applied');
    if (reversalsOf(r.id).some(open)) return err('reversal_already_open');
    if (rf !== r.from_member_id && rf !== r.to_member_id) return err('not_allowed');
    if (rf === me.id) {
      // personally: I am a party
    } else {
      const guest = active(rf);
      if (!isGuest(guest) || !isAdmin(me)) return err('not_allowed');
      if (me.id === r.from_member_id || me.id === r.to_member_id || me.id === r.created_by || me.id === r.decided_by) return err('party_cannot_act');
    }
    const row = { id: body.p_reversal_id, trip_id: t.id, repayment_id: r.id, status: 'requested', requested_by: me.id, requested_for: rf, requested_at: ctx.iso(), reason, override_proposed_by: null, override_category: null, override_reason: null, override_proposed_at: null, decided_by: null, decided_at: null, decision_note: null, is_override: false, version: 1 };
    state.reversals.push(row);
    event('reversal.request', r.id, row.id, null, 'requested', rf, reason);
    return ok([{ reversal_id: row.id, version: 1, status: 'requested', created: true }]);
  }

  // ---- everything below acts on an existing reversal
  const v = state.reversals.find((x) => x.id === body.p_reversal_id && x.trip_id === t.id);
  if (!v) return err('reversal_not_found');
  const r = state.repayments.find((x) => x.id === v.repayment_id)!;
  const counterparty = v.requested_for === r.from_member_id ? r.to_member_id : r.from_member_id;
  const participants = new Set<string>([r.from_member_id, r.to_member_id, r.created_by, v.requested_by, v.requested_for]);
  for (const e of state.events.filter((x) => x.repayment_id === r.id)) { participants.add(e.actor_member_id); participants.add(e.represented_member_id); }
  if (r.decided_by) participants.add(r.decided_by);
  const apply = (decisionEvent: string, byOverride: boolean, note: string | null) => {
    const prev = v.status;
    v.status = 'applied';
    v.decided_by = me.id;
    v.decided_at = ctx.iso();
    v.decision_note = note;
    v.is_override = byOverride;
    mutate(v);
    event(decisionEvent, r.id, v.id, prev, 'applied', byOverride ? me.id : counterparty);
    event('reversal.apply', r.id, v.id, prev, 'applied', counterparty);
  };
  const stale = () => (body.p_expected_version !== v.version ? err('version_conflict') : !open(v) ? err('reversal_not_open') : null);
  const out = () => ok([{ reversal_id: v.id, version: v.version, status: v.status, changed: true }]);

  if (fn === 'respond_reversal') {
    const bad = stale();
    if (bad) return bad;
    const cp = active(counterparty);
    let allowed = false;
    let represented = counterparty;
    if (cp && !isGuest(cp)) allowed = me.id === cp.id;
    else if (cp && isAdmin(me)) allowed = me.id !== r.from_member_id && me.id !== r.to_member_id && me.id !== r.created_by && me.id !== v.requested_by;
    if (!allowed) return err(me.id === v.requested_by || me.id === v.requested_for || me.id === r.from_member_id || me.id === r.to_member_id ? 'party_cannot_act' : 'not_allowed');
    if (!['acknowledge', 'decline'].includes(body.p_decision)) return err('invalid_repayment');
    const note = body.p_note ? String(body.p_note).trim() || null : null;
    if (body.p_decision === 'acknowledge') apply('reversal.acknowledge', false, note);
    else {
      const prev = v.status;
      v.status = 'declined';
      v.decided_by = me.id;
      v.decided_at = ctx.iso();
      v.decision_note = note;
      mutate(v);
      event('reversal.decline', r.id, v.id, prev, 'declined', represented, note);
    }
    return out();
  }

  if (fn === 'withdraw_reversal') {
    const bad = stale();
    if (bad) return bad;
    if (me.id !== v.requested_by) return err('not_allowed');
    const prev = v.status;
    v.status = 'withdrawn';
    v.decided_by = me.id;
    v.decided_at = ctx.iso();
    mutate(v);
    event('reversal.withdraw', r.id, v.id, prev, 'withdrawn', v.requested_for);
    return out();
  }

  if (fn === 'remind_reversal') {
    if (archived) return err('trip_archived');
    if (!open(v) || v.status !== 'requested') return err('reversal_not_open');
    if (me.id !== v.requested_by) return err('not_allowed');
    const last = state.events.filter((e) => e.reversal_id === v.id && e.action === 'reversal.remind').map((e) => Date.parse(e.acted_at)).sort((a, b) => b - a)[0];
    if (last !== undefined && now() < last + 24 * HOUR) return err('reminder_too_soon');
    event('reversal.remind', r.id, v.id, 'requested', 'requested', v.requested_for);
    return ok([{ reversal_id: v.id, version: v.version, status: v.status, reminded_at: ctx.iso() }]);
  }

  // ---- the admin override
  const evidence = (): null | 'override_threshold_not_met' | 'override_evidence_missing' | 'override_not_eligible' => {
    const cp = active(counterparty);
    if (!cp || isGuest(cp)) return 'override_not_eligible';
    const start = Date.parse(v.requested_at);
    if (now() < start + 14 * DAY) return 'override_threshold_not_met';
    const times = state.events.filter((e) => e.reversal_id === v.id && e.action === 'reversal.remind').map((e) => Date.parse(e.acted_at)).sort((a, b) => a - b);
    if (times.length < 2 || times[0]! < start + 7 * DAY || times[1]! < times[0]! + 24 * HOUR || times[1]! > now()) return 'override_evidence_missing';
    return null;
  };

  if (fn === 'propose_override') {
    if (archived) return err('trip_archived');
    if (body.p_category !== 'counterparty_unresponsive') return err('override_not_eligible');
    const reason = String(body.p_reason ?? '').trim();
    if (reason.length < 20 || reason.length > 200) return err('reversal_reason_required');
    if (!isAdmin(me)) return err('not_admin');
    const bad = stale();
    if (bad) return bad;
    if (v.status !== 'requested') return err('reversal_not_open');
    if (participants.has(me.id)) return err('party_cannot_act');
    const problem = evidence();
    if (problem) return err(problem);
    v.status = 'override_proposed';
    v.override_proposed_by = me.id;
    v.override_category = 'counterparty_unresponsive';
    v.override_reason = reason;
    v.override_proposed_at = ctx.iso();
    mutate(v);
    event('reversal.override_propose', r.id, v.id, 'requested', 'override_proposed', me.id, reason);
    return out();
  }

  if (fn === 'decide_override') {
    if (!isAdmin(me)) return err('not_admin');
    const bad = stale();
    if (bad) return bad;
    if (v.status !== 'override_proposed') return err('reversal_not_open');
    if (me.id === v.override_proposed_by) return err('override_proposer_cannot_approve');
    if (participants.has(me.id)) return err('party_cannot_act');
    if (!['approve', 'refuse'].includes(body.p_decision)) return err('invalid_repayment');
    const note = body.p_note ? String(body.p_note).trim() || null : null;
    if (body.p_decision === 'approve') {
      const problem = evidence();
      if (problem) return err(problem);
      apply('reversal.override_approve', true, note);
    } else {
      v.status = 'override_refused';
      v.decided_by = me.id;
      v.decided_at = ctx.iso();
      v.decision_note = note;
      mutate(v);
      event('reversal.override_refuse', r.id, v.id, 'override_proposed', 'override_refused', me.id, note);
    }
    return out();
  }

  return err('unknown_function');
}
