import { sumMinor } from './money';
import type { Repayment, RepaymentEvent, RepaymentReversal } from './repayment';
import type { TripDetails, TripMember } from './tripDetails';

/**
 * What a screen should OFFER the signed-in person on a repayment or a reversal (M7 Checkpoint 4).
 *
 * THIS IS A PREVIEW, NEVER AN AUTHORITY. The database decides who may record, confirm, reject, cancel, request, answer, withdraw, remind,
 * propose or approve (ADR-066, rules R1 to R4b and the Participant rule); it re-checks every one of these. These helpers only decide which
 * buttons to show so that nobody is offered something the rules would refuse, and they never send anything. A wrong answer here can at
 * worst show a button that the database then refuses with a clear message, or hide one the person could have used (they can still reload).
 *
 * Three identities are kept apart: the signed-in person (the AUTHENTICATED ACTOR), the party they act for (the REPRESENTED PARTICIPANT; a
 * guest, when an admin acts as a proxy) and the COUNTERPARTY (the other party of the same repayment).
 */

export const OVERRIDE_WAIT_DAYS = 14;
export const OVERRIDE_FIRST_REMINDER_DAY = 7;
export const REMINDER_SPACING_HOURS = 24;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface ActionContext {
  details: TripDetails;
  /** The signed-in account id, or null. */
  userId: string | null;
}

const meOf = (c: ActionContext): TripMember | null => (c.userId === null ? null : (c.details.members.find((m) => m.userId !== null && m.userId === c.userId) ?? null));
const activeMember = (c: ActionContext, id: string): TripMember | null => c.details.members.find((m) => m.id === id) ?? null;
/** A guest is a friend added by name, with no account. */
const isGuest = (m: TripMember | null): boolean => m !== null && (m.isGuest || m.userId === null);
const isAdmin = (m: TripMember | null): boolean => m !== null && m.role === 'admin';
const archived = (c: ActionContext): boolean => c.details.trip.status === 'archived';

// ---------------------------------------------------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------------------------------------------------
export interface PayerOption {
  memberId: string;
  /** True when an admin records for a guest payer (R1). */
  proxy: boolean;
}

/** Who the signed-in person may record a payment FROM: themselves, and (as an admin) any guest. Nobody on an archived trip. */
export function payerOptions(c: ActionContext): PayerOption[] {
  const me = meOf(c);
  if (!me || archived(c)) return [];
  const options: PayerOption[] = [{ memberId: me.id, proxy: false }];
  if (isAdmin(me)) for (const m of c.details.members) if (isGuest(m)) options.push({ memberId: m.id, proxy: true });
  return options;
}

/** Who a payment from `payerId` can go TO: any other active member; when an admin records for a guest, never the admin themselves (R1). */
export function receiverOptions(c: ActionContext, payerId: string): string[] {
  const me = meOf(c);
  if (!me || archived(c)) return [];
  return c.details.members.filter((m) => m.id !== payerId && !(payerId !== me.id && m.id === me.id)).map((m) => m.id);
}

// ---------------------------------------------------------------------------------------------------------------------
// A pending repayment: confirm, reject, cancel
// ---------------------------------------------------------------------------------------------------------------------
export interface RepaymentActions {
  /** Confirm or reject (the receiver, or an admin for a guest receiver under R2). */
  canDecide: boolean;
  /** When an admin decides for a guest receiver: the guest's member id. */
  decideForMemberId: string | null;
  /** Cancel while pending (the payer, the recorder, or an admin for a repayment with a guest party under R3). */
  canCancel: boolean;
  cancelForMemberId: string | null;
}

const NONE: RepaymentActions = { canDecide: false, decideForMemberId: null, canCancel: false, cancelForMemberId: null };

export function repaymentActions(c: ActionContext, r: Repayment): RepaymentActions {
  const me = meOf(c);
  if (!me || r.status !== 'pending') return NONE;
  const payer = activeMember(c, r.fromMemberId);
  const receiver = activeMember(c, r.toMemberId);
  if (!payer || !receiver) return NONE; // someone involved has left: nobody can act in the app

  // R2: the receiver decides; for a guest receiver an admin who is neither the payer nor the recorder may decide.
  let canDecide = false;
  let decideFor: string | null = null;
  if (!isGuest(receiver)) canDecide = me.id === receiver.id;
  else if (isAdmin(me) && me.id !== r.fromMemberId && me.id !== r.createdBy && me.id !== receiver.id) {
    canDecide = true;
    decideFor = receiver.id;
  }

  // Cancel: the payer (own) or the recorder; an admin only under R3 for a guest party.
  let canCancel = me.id === r.fromMemberId || me.id === r.createdBy;
  let cancelFor: string | null = null;
  if (!canCancel && isAdmin(me)) {
    if (isGuest(payer) && me.id !== r.toMemberId) {
      canCancel = true; // R1-style proxy for a guest payer (the admin is not the receiver)
      cancelFor = payer.id;
    } else if (isGuest(receiver) && me.id !== r.fromMemberId && me.id !== r.createdBy) {
      canCancel = true; // R2-style proxy for a guest receiver
      cancelFor = receiver.id;
    }
  }
  return { canDecide, decideForMemberId: decideFor, canCancel, cancelForMemberId: cancelFor };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reversals
// ---------------------------------------------------------------------------------------------------------------------
export const isOpenReversal = (v: Pick<RepaymentReversal, 'status'>): boolean => v.status === 'requested' || v.status === 'override_proposed';

/** The reversals of one repayment, newest first. */
export const reversalsOf = (repaymentId: string, reversals: readonly RepaymentReversal[]): RepaymentReversal[] =>
  reversals.filter((v) => v.repaymentId === repaymentId).sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0));

/**
 * True when `memberId` has ALREADY acted as a proxy (as the actor, for someone else) for the OPPOSITE party of this repayment than `forId`.
 * No admin ever acts on both sides of one repayment (ADR-066 R4a/R4b, enforced by the database since migration #13). Acting again for the
 * SAME guest is fine. It reads the history when it is loaded and falls back to the stored rows (who recorded it, who confirmed it, who
 * asked or answered a correction) when it is not, so the preview never offers something the database would refuse.
 */
export function proxySideConflict(memberId: string, forId: string, r: Repayment, reversals: readonly RepaymentReversal[], events: readonly RepaymentEvent[] = []): boolean {
  const represented = new Set<string>();
  for (const e of events) if (e.actorMemberId === memberId && e.representedMemberId !== memberId) represented.add(e.representedMemberId);
  if (r.createdBy === memberId && r.fromMemberId !== memberId) represented.add(r.fromMemberId); // recorded for the guest payer
  if (r.status === 'confirmed' && r.decidedBy === memberId && r.toMemberId !== memberId) represented.add(r.toMemberId); // confirmed for the guest receiver
  for (const v of reversalsOf(r.id, reversals)) {
    if (v.requestedBy === memberId && v.requestedFor !== memberId) represented.add(v.requestedFor);
    const counterparty = reversalCounterparty(r, v);
    if (v.decidedBy === memberId && v.decidedBy !== counterparty && !v.isOverride && (v.status === 'applied' || v.status === 'declined')) represented.add(counterparty);
  }
  return [...represented].some((id) => (id === r.fromMemberId || id === r.toMemberId) && id !== forId);
}

export interface ReversalRequestOption {
  /** null = on my own behalf. A guest's member id = I (an admin) ask for them (R4a). */
  requestedFor: string | null;
  memberId: string;
}

export type ReversalRequestState =
  | { can: true; options: ReversalRequestOption[] }
  | { can: false; reason: 'not_confirmed' | 'archived' | 'already_open' | 'already_applied' | 'not_a_party' };

/** Whether a correction can be requested for a repayment, and on whose behalf. */
export function reversalRequestState(c: ActionContext, r: Repayment, reversals: readonly RepaymentReversal[], events: readonly RepaymentEvent[] = []): ReversalRequestState {
  if (r.status !== 'confirmed') return { can: false, reason: 'not_confirmed' };
  const mine = reversalsOf(r.id, reversals);
  if (mine.some((v) => v.status === 'applied')) return { can: false, reason: 'already_applied' };
  if (mine.some(isOpenReversal)) return { can: false, reason: 'already_open' };
  if (archived(c)) return { can: false, reason: 'archived' };
  const me = meOf(c);
  if (!me) return { can: false, reason: 'not_a_party' };
  const options: ReversalRequestOption[] = [];
  if (me.id === r.fromMemberId || me.id === r.toMemberId) options.push({ requestedFor: null, memberId: me.id });
  else if (isAdmin(me) && me.id !== r.createdBy) {
    // R4a: an admin who is not a party and not the recorder may ask on behalf of a guest party, unless they already acted for the other side
    for (const id of [r.fromMemberId, r.toMemberId]) if (isGuest(activeMember(c, id)) && !proxySideConflict(me.id, id, r, reversals, events)) options.push({ requestedFor: id, memberId: id });
  }
  return options.length ? { can: true, options } : { can: false, reason: 'not_a_party' };
}

/** The other party of the repayment relative to the person the request is for. */
export const reversalCounterparty = (r: Repayment, v: Pick<RepaymentReversal, 'requestedFor'>): string => (v.requestedFor === r.fromMemberId ? r.toMemberId : r.fromMemberId);

/**
 * Everyone who took part in this repayment, from what the rows say: the payer, the receiver, the recorder, whoever confirmed, rejected or
 * cancelled, and for every correction the requester, the person it was for, whoever answered it and whoever proposed an override. (The
 * database also reads its event history; every name that matters is already on these rows before an override is decided.)
 */
export function participantsOf(r: Repayment, reversals: readonly RepaymentReversal[], events: readonly RepaymentEvent[] = []): Set<string> {
  const set = new Set<string>([r.fromMemberId, r.toMemberId, r.createdBy]);
  if (r.decidedBy) set.add(r.decidedBy);
  for (const v of reversalsOf(r.id, reversals)) {
    set.add(v.requestedBy);
    set.add(v.requestedFor);
    if (v.decidedBy) set.add(v.decidedBy);
    if (v.overrideProposedBy) set.add(v.overrideProposedBy);
  }
  for (const e of events) {
    set.add(e.actorMemberId);
    set.add(e.representedMemberId);
  }
  return set;
}

export interface OverrideEvidence {
  /** Whole days the request has been open (by the browser's clock; only a hint, the database uses its own). */
  daysOpen: number;
  waitMet: boolean;
  /** When the 14 days are over. */
  waitEndsAt: string | null;
  reminders: string[];
  /** The earliest the first reminder counts (day 7). */
  firstReminderFrom: string | null;
  /** The earliest the next reminder can be sent (24 hours after the last one). */
  nextReminderAt: string | null;
  remindersMet: boolean;
  /** Both conditions hold by this preview. */
  met: boolean;
}

/** The two things an override needs, worked out from the request's own timestamps and its reminder events. Preview only. */
export function overrideEvidence(v: RepaymentReversal, events: readonly RepaymentEvent[], nowMs: number): OverrideEvidence {
  const start = Date.parse(v.requestedAt);
  if (!Number.isFinite(start)) return { daysOpen: 0, waitMet: false, waitEndsAt: null, reminders: [], firstReminderFrom: null, nextReminderAt: null, remindersMet: false, met: false };
  const reminders = events
    .filter((e) => e.action === 'reversal.remind' && e.reversalId === v.id)
    .map((e) => e.actedAt)
    .sort();
  const times = reminders.map((t) => Date.parse(t));
  const first = times[0];
  const second = times[1];
  const waitEnds = start + OVERRIDE_WAIT_DAYS * DAY;
  const firstFrom = start + OVERRIDE_FIRST_REMINDER_DAY * DAY;
  const remindersMet =
    first !== undefined && second !== undefined && first >= firstFrom && second >= first + REMINDER_SPACING_HOURS * HOUR && second <= nowMs;
  const last = times.length ? times[times.length - 1]! : null;
  const waitMet = nowMs >= waitEnds;
  return {
    daysOpen: Math.max(0, Math.floor((nowMs - start) / DAY)),
    waitMet,
    waitEndsAt: new Date(waitEnds).toISOString(),
    reminders,
    firstReminderFrom: new Date(firstFrom).toISOString(),
    nextReminderAt: last === null ? null : new Date(last + REMINDER_SPACING_HOURS * HOUR).toISOString(),
    remindersMet,
    met: waitMet && remindersMet,
  };
}

export interface ReversalActions {
  /** Acknowledge or decline (the counterparty, or an admin for a guest counterparty under R4b). */
  canRespond: boolean;
  respondForMemberId: string | null;
  /** Withdraw (the requester). */
  canWithdraw: boolean;
  /** Send a reminder (the requester, while it is still only requested, on an active trip, not within 24 hours of the last one). */
  canRemind: boolean;
  /** When the next reminder could be sent, if one was sent less than 24 hours ago. */
  remindAgainAt: string | null;
  /** Propose an admin override (an admin who took no part, with the evidence, an account-holding counterparty). */
  canPropose: boolean;
  /** Why proposing is not offered, for an admin who is otherwise allowed to see it. */
  proposeBlocked: 'wait' | 'reminders' | 'counterparty_guest' | null;
  /** Approve or refuse a proposed override (a second independent admin). */
  canDecideOverride: boolean;
  /** The signed-in person asked for this correction (so the screen can say "you"). */
  iAmRequester: boolean;
}

const NO_REVERSAL: ReversalActions = {
  canRespond: false, respondForMemberId: null, canWithdraw: false, canRemind: false, remindAgainAt: null, canPropose: false, proposeBlocked: null, canDecideOverride: false, iAmRequester: false,
};

export function reversalActions(c: ActionContext, r: Repayment, v: RepaymentReversal, reversals: readonly RepaymentReversal[], events: readonly RepaymentEvent[], nowMs: number): ReversalActions {
  const me = meOf(c);
  if (!me || !isOpenReversal(v)) return NO_REVERSAL;
  const counterparty = activeMember(c, reversalCounterparty(r, v));
  const iAmRequester = me.id === v.requestedBy;

  // Acknowledge or decline: the counterparty; for a guest counterparty an admin who is not a party, not the recorder and not the requester (R4b).
  let canRespond = false;
  let respondFor: string | null = null;
  if (counterparty) {
    if (!isGuest(counterparty)) canRespond = me.id === counterparty.id;
    else if (isAdmin(me) && me.id !== r.fromMemberId && me.id !== r.toMemberId && me.id !== r.createdBy && me.id !== v.requestedBy && !proxySideConflict(me.id, counterparty.id, r, reversals, events)) {
      canRespond = true;
      respondFor = counterparty.id;
    }
  }

  const canWithdraw = iAmRequester;

  // Remind: the requester only, while still "requested", and not within 24 hours of the previous reminder.
  let canRemind = false;
  let remindAgainAt: string | null = null;
  if (iAmRequester && v.status === 'requested' && !archived(c)) {
    const last = events
      .filter((e) => e.action === 'reversal.remind' && e.reversalId === v.id)
      .map((e) => Date.parse(e.actedAt))
      .filter(Number.isFinite)
      .sort((a, b) => b - a)[0];
    if (last !== undefined && nowMs < last + REMINDER_SPACING_HOURS * HOUR) remindAgainAt = new Date(last + REMINDER_SPACING_HOURS * HOUR).toISOString();
    else canRemind = true;
  }

  // Override: an admin who took no part.
  const participants = participantsOf(r, reversals, events);
  const independentAdmin = isAdmin(me) && !participants.has(me.id);
  let canPropose = false;
  let proposeBlocked: ReversalActions['proposeBlocked'] = null;
  if (independentAdmin && v.status === 'requested' && !archived(c)) {
    if (!counterparty || isGuest(counterparty)) proposeBlocked = 'counterparty_guest';
    else {
      const ev = overrideEvidence(v, events, nowMs);
      if (!ev.waitMet) proposeBlocked = 'wait';
      else if (!ev.remindersMet) proposeBlocked = 'reminders';
      else canPropose = true;
    }
  }
  const canDecideOverride = independentAdmin && v.status === 'override_proposed' && me.id !== v.overrideProposedBy;

  return { canRespond, respondForMemberId: respondFor, canWithdraw, canRemind, remindAgainAt, canPropose, proposeBlocked, canDecideOverride, iAmRequester };
}

// ---------------------------------------------------------------------------------------------------------------------
// "Payments to confirm": what is waiting for the signed-in person
// ---------------------------------------------------------------------------------------------------------------------
export type ActionItemKind = 'confirm_receipt' | 'answer_correction' | 'decide_override';

export interface ActionItem {
  kind: ActionItemKind;
  repaymentId: string;
  reversalId: string | null;
  amountMinor: number;
  /** When it started waiting (the payment was recorded, or the correction was requested). */
  since: string;
  /** The guest the person would act for, when acting as a proxy. */
  forMemberId: string | null;
}

export interface WaitingItem {
  kind: 'my_payment_pending' | 'my_correction_pending';
  repaymentId: string;
  reversalId: string | null;
  amountMinor: number;
  since: string;
}

export interface ActionItems {
  /** Waiting for the signed-in person's decision. THE COUNT shown in the badge is `toAnswer.length`. */
  toAnswer: ActionItem[];
  /** Started by the signed-in person and waiting for someone else (they may cancel or withdraw it). Not counted. */
  waitingForOthers: WaitingItem[];
  count: number;
}

/**
 * The items the badge counts: only things the signed-in person can DECIDE now: a payment to confirm or reject, a correction to
 * acknowledge or decline, an override to approve or refuse. Items they started themselves are listed apart and never counted, and other
 * people's pending payments are not counted at all.
 */
export function actionItems(c: ActionContext, repayments: readonly Repayment[], reversals: readonly RepaymentReversal[]): ActionItems {
  const me = meOf(c);
  const toAnswer: ActionItem[] = [];
  const waiting: WaitingItem[] = [];
  if (!me) return { toAnswer, waitingForOthers: waiting, count: 0 };
  const byId = new Map(repayments.map((r) => [r.id, r]));
  for (const r of repayments) {
    if (r.status !== 'pending') continue;
    const a = repaymentActions(c, r);
    if (a.canDecide) toAnswer.push({ kind: 'confirm_receipt', repaymentId: r.id, reversalId: null, amountMinor: r.amountMinor, since: r.createdAt, forMemberId: a.decideForMemberId });
    else if (a.canCancel && (me.id === r.fromMemberId || me.id === r.createdBy)) waiting.push({ kind: 'my_payment_pending', repaymentId: r.id, reversalId: null, amountMinor: r.amountMinor, since: r.createdAt });
  }
  for (const v of reversals) {
    if (!isOpenReversal(v)) continue;
    const r = byId.get(v.repaymentId);
    if (!r) continue;
    const a = reversalActions(c, r, v, reversals, [], 0);
    if (a.canRespond) toAnswer.push({ kind: 'answer_correction', repaymentId: r.id, reversalId: v.id, amountMinor: r.amountMinor, since: v.requestedAt, forMemberId: a.respondForMemberId });
    else if (a.canDecideOverride) toAnswer.push({ kind: 'decide_override', repaymentId: r.id, reversalId: v.id, amountMinor: r.amountMinor, since: v.overrideProposedAt ?? v.requestedAt, forMemberId: null });
    else if (a.iAmRequester) waiting.push({ kind: 'my_correction_pending', repaymentId: r.id, reversalId: v.id, amountMinor: r.amountMinor, since: v.requestedAt });
  }
  const newestFirst = <T extends { since: string }>(x: T[]) => x.sort((p, q) => (p.since < q.since ? 1 : p.since > q.since ? -1 : 0));
  newestFirst(toAnswer);
  newestFirst(waiting);
  return { toAnswer, waitingForOthers: waiting, count: toAnswer.length };
}

/**
 * Money of a pending repayment from one member to another, for showing "awaiting confirmation" beside a suggested payment. Information only:
 * it is never deducted from a balance or a suggestion.
 */
export function pendingBetween(repayments: readonly Repayment[], fromMemberId: string, toMemberId: string): number {
  return sumMinor(repayments.filter((r) => r.status === 'pending' && r.fromMemberId === fromMemberId && r.toMemberId === toMemberId).map((r) => r.amountMinor));
}
