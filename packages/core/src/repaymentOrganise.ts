import { repaymentActions, type ActionContext } from './repaymentActions';
import type { Repayment } from './repayment';
import type { RepaymentState } from './repaymentLedger';
import type { TripDetails, TripMember } from './tripDetails';

/**
 * How the Repayments tab ORGANISES what the database already stores (UI refinement round after M7 live stages 1 to 6).
 * Nothing here changes a status, a balance or a permission. The filters are display filters only.
 */

export const REPAYMENT_FILTERS: readonly RepaymentState[] = ['pending', 'confirmed', 'rejected', 'cancelled'];
export const DEFAULT_REPAYMENT_FILTER: RepaymentState = 'pending';

/** Reads a filter from an address parameter; anything unknown falls back to Pending. */
export const parseRepaymentFilter = (v: string | null | undefined): RepaymentState => ((REPAYMENT_FILTERS as readonly string[]).includes(v ?? '') ? (v as RepaymentState) : DEFAULT_REPAYMENT_FILTER);

/** How many repayments are in each state. The four counts always add up to the number of repayments given. */
export function countByStatus(repayments: readonly Pick<Repayment, 'status'>[]): Record<RepaymentState, number> {
  const out: Record<RepaymentState, number> = { pending: 0, confirmed: 0, rejected: 0, cancelled: 0 };
  for (const r of repayments) out[r.status] += 1;
  return out;
}

export const filterByStatus = <T extends Pick<Repayment, 'status'>>(repayments: readonly T[], status: RepaymentState): T[] => repayments.filter((r) => r.status === status);

export interface PendingGroups {
  /** The signed-in person can confirm or reject these. */
  needsMyResponse: Repayment[];
  /** The signed-in person recorded or is paying these and is waiting for someone else. */
  waitingForOthers: Repayment[];
  /** Everyone else's pending payments. */
  others: Repayment[];
}

/** Splits the pending repayments for the Pending filter. Every pending repayment is in exactly one group. */
export function groupPending(c: ActionContext, repayments: readonly Repayment[]): PendingGroups {
  const me = c.userId === null ? null : (c.details.members.find((m) => m.userId !== null && m.userId === c.userId) ?? null);
  const out: PendingGroups = { needsMyResponse: [], waitingForOthers: [], others: [] };
  for (const r of repayments) {
    if (r.status !== 'pending') continue;
    const a = repaymentActions(c, r);
    if (a.canDecide) out.needsMyResponse.push(r);
    else if (me && (r.fromMemberId === me.id || r.createdBy === me.id)) out.waitingForOthers.push(r);
    else out.others.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Guest-party routes (ADR-066 R1 to R4b), explained
// ---------------------------------------------------------------------------------------------------------------------
const isGuest = (m: TripMember | undefined): boolean => m !== undefined && (m.isGuest || m.userId === null);

export interface ConfirmationRoute {
  /** receiver = the receiver has an account and answers personally. independent_admin = a guest receiver is answered for by an eligible admin. none = nobody can right now. */
  kind: 'receiver' | 'independent_admin' | 'none';
  /** Admins who could confirm for a guest receiver (not the payer, not the recorder). */
  eligibleAdminIds: string[];
  /** The plain-language explanation when nobody can confirm. */
  message: string | null;
  /** Valid ways forward under the existing rules, only the ones the actual trip membership allows. */
  options: ('promote_admin' | 'guest_claims_spot' | 'cancel')[];
}

/**
 * Who can confirm a repayment that is (or would be) recorded by `createdBy` from `from` to `to`. A guest receiver cannot answer, so an
 * admin who is neither the payer nor the recorder answers for them (R2). When there is no such admin the repayment cannot be confirmed
 * until one exists, or the guest claims their spot with an account. Preview only: the database decides.
 */
export function confirmationRoute(details: TripDetails, p: { from: string; to: string; createdBy: string }): ConfirmationRoute {
  const byId = new Map(details.members.map((m) => [m.id, m]));
  const receiver = byId.get(p.to);
  if (!receiver || !isGuest(receiver)) return { kind: 'receiver', eligibleAdminIds: [], message: null, options: [] };
  const eligible = details.members.filter((m) => m.role === 'admin' && !isGuest(m) && m.id !== p.from && m.id !== p.createdBy && m.id !== p.to).map((m) => m.id);
  if (eligible.length > 0) return { kind: 'independent_admin', eligibleAdminIds: eligible, message: null, options: [] };
  // Nobody can confirm right now. Offer only what the actual membership allows.
  const canPromote = details.members.some((m) => m.role !== 'admin' && !isGuest(m) && m.id !== p.from && m.id !== p.createdBy && m.id !== p.to);
  const options: ConfirmationRoute['options'] = [];
  if (canPromote) options.push('promote_admin');
  options.push('guest_claims_spot', 'cancel');
  const guest = receiver.displayName;
  const ways = [canPromote ? 'make another member who is not involved an admin' : null, `invite ${guest} to claim their spot with an account`].filter(Boolean).join(', or ');
  return {
    kind: 'none',
    eligibleAdminIds: [],
    message: `An independent admin is required to confirm this repayment for ${guest}, who has no account. The person who recorded it or paid it can't confirm it. To go ahead: ${ways}. Until then it stays pending and can be cancelled.`,
    options,
  };
}

/** Why an admin cannot record a payment that comes from a guest TO themselves (R1), so the form can say so instead of just hiding them. */
export const ADMIN_CANNOT_RECEIVE_FOR_GUEST =
  "You can't record a payment from a guest to yourself, because one admin can't act on both sides. Ask another admin to record it, or invite the guest to claim their spot so they can record it themselves.";

// ---------------------------------------------------------------------------------------------------------------------
// "What happens next" for a pending repayment, in plain words (UX only; every rule above is unchanged)
// ---------------------------------------------------------------------------------------------------------------------
export interface PendingNextStep {
  /** you_decide = the viewer can confirm or reject (the buttons show); waiting_receiver / waiting_admin = someone else must act; blocked = nobody can yet. */
  kind: 'you_decide' | 'waiting_receiver' | 'waiting_admin' | 'blocked';
  headline: string;
  detail: string;
  /** Valid ways forward, only for an admin viewer on a blocked repayment (the screen sends them to the Members tab). */
  steps: string[];
  showMembersLink: boolean;
}

const joinNames = (names: string[]): string => (names.length <= 2 ? names.join(' or ') : `${names.slice(0, 2).join(', ')} or another admin`);

/**
 * Who has to act next on a PENDING repayment, and why the viewer cannot, using the existing rules (repaymentActions + confirmationRoute). It never
 * grants anything: it explains. A repayment that is not pending returns null. Nothing here suggests that a blocked repayment is confirmed.
 */
export function pendingNextStep(details: TripDetails, userId: string | null, r: Repayment): PendingNextStep | null {
  if (r.status !== 'pending') return null;
  const byId = new Map(details.members.map((m) => [m.id, m]));
  const me = userId === null ? undefined : details.members.find((m) => m.userId !== null && m.userId === userId);
  const receiver = byId.get(r.toMemberId);
  const payer = byId.get(r.fromMemberId);
  if (!receiver || !payer) {
    return { kind: 'blocked', headline: "This payment can't be confirmed in the app", detail: 'One of the people involved has left the trip, so nobody can confirm it. It does not change any balance.', steps: [], showMembersLink: false };
  }
  const actions = repaymentActions({ details, userId }, r);
  if (actions.canDecide) {
    const forGuest = actions.decideForMemberId !== null;
    return {
      kind: 'you_decide',
      headline: forGuest ? `Your confirmation is needed for ${receiver.displayName}` : 'Please confirm that you received this payment',
      detail: forGuest
        ? `${receiver.displayName} has no account, so an admin who is not part of this payment answers for them. Confirm only if you know they received it.`
        : 'It only counts in the balances once you confirm. Reject it if it is wrong.',
      steps: [],
      showMembersLink: false,
    };
  }
  const route = confirmationRoute(details, { from: r.fromMemberId, to: r.toMemberId, createdBy: r.createdBy });
  const involved = me !== undefined && (me.id === r.fromMemberId || me.id === r.createdBy);
  const mistake = involved ? ' If it was recorded by mistake, you can cancel it.' : '';
  if (route.kind === 'receiver') {
    return {
      kind: 'waiting_receiver',
      headline: `Waiting for ${receiver.displayName} to confirm`,
      detail: `${receiver.displayName} needs to confirm that they received the payment. Until then it does not change any balance.${mistake}`,
      steps: [],
      showMembersLink: false,
    };
  }
  if (route.kind === 'independent_admin') {
    const names = route.eligibleAdminIds.map((id) => byId.get(id)?.displayName ?? 'an admin');
    return {
      kind: 'waiting_admin',
      headline: `Waiting for an admin to confirm for ${receiver.displayName}`,
      detail: `${receiver.displayName} has no account, so an admin who is not part of this payment confirms for them (${joinNames(names)}). The person who paid or recorded it can't confirm it, because one person can't act on both sides.${mistake}`,
      steps: [],
      showMembersLink: false,
    };
  }
  const iAmAdmin = me !== undefined && me.role === 'admin';
  const steps: string[] = [];
  if (route.options.includes('promote_admin')) steps.push('Make another member, who is not part of this payment, an admin.');
  steps.push(`Invite ${receiver.displayName} to claim their place with an account, so they can confirm it themselves.`);
  return {
    kind: 'blocked',
    headline: "This payment can't be confirmed yet",
    detail: `${receiver.displayName} has no account, and nobody who is not part of this payment can confirm for them. It stays pending and does not change any balance.${mistake}`,
    steps: iAmAdmin ? steps : [],
    showMembersLink: iAmAdmin,
  };
}
