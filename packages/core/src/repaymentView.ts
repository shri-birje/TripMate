import type { Repayment, RepaymentEvent, RepaymentEventAction, RepaymentMethod, RepaymentReversal } from './repayment';
import type { RepaymentState, ReversalState } from './repaymentLedger';

/**
 * Words for repayments, reversals and their history (M7 Checkpoint 4). Presentation only: no state is decided here. Every line is built from
 * what the database stored (the event rows) and nothing is invented: a line names the authenticated actor and, when an admin acted for a
 * guest, the represented person.
 */

export const REPAYMENT_STATE_LABELS: Record<RepaymentState, string> = { pending: 'Pending', confirmed: 'Confirmed', rejected: 'Rejected', cancelled: 'Cancelled' };
export const repaymentStateLabel = (s: RepaymentState): string => REPAYMENT_STATE_LABELS[s];

export const REVERSAL_STATE_LABELS: Record<ReversalState, string> = {
  requested: 'Correction requested',
  override_proposed: 'Override proposed',
  applied: 'Corrected',
  declined: 'Correction declined',
  withdrawn: 'Correction withdrawn',
  override_refused: 'Override refused',
};
export const reversalStateLabel = (s: ReversalState): string => REVERSAL_STATE_LABELS[s];

export const METHOD_LABELS: Record<RepaymentMethod, string> = { upi: 'UPI', cash: 'Cash', bank: 'Bank transfer', other: 'Other' };
export const methodLabel = (m: RepaymentMethod): string => METHOD_LABELS[m];

/** The plain statement shown above the Record button and on the form. The app never moves money. */
export const RECORD_EXPLANATION = 'Record a payment you have already made outside TripMate.';
export const NO_MONEY_NOTE = "TripMate doesn't move any money. It only keeps a record of payments you made yourselves.";
export const WHY_CONFIRM_NOTE = 'The person who was paid confirms it. Until they do, it does not change anyone\'s balance.';

export interface EventLine {
  /** One sentence, for example "Asha recorded the payment". */
  text: string;
  /** Set when an admin acted for a guest: the guest's name. */
  onBehalfOf: string | null;
  at: string;
  action: RepaymentEventAction;
  reason: string | null;
}

type Name = (memberId: string) => string;

const VERBS: Record<RepaymentEventAction, string> = {
  'repayment.create': 'recorded the payment',
  'repayment.confirm': 'confirmed the payment',
  'repayment.reject': 'rejected the payment',
  'repayment.cancel': 'cancelled the payment',
  'repayment.attest': 'recorded the payment as settled (recorded by the trip owner, not confirmed by the other person)',
  'reversal.request': 'asked for a correction',
  'reversal.remind': 'sent a reminder',
  'reversal.acknowledge': 'agreed to the correction',
  'reversal.decline': 'declined the correction',
  'reversal.withdraw': 'withdrew the correction request',
  'reversal.override_propose': 'proposed an admin override',
  'reversal.override_approve': 'approved the admin override',
  'reversal.override_refuse': 'refused the admin override',
  'reversal.apply': 'The correction was applied',
  'reversal.owner_apply': 'undid the payment (recorded by the trip owner)',
};

/** The history of a repayment as sentences, oldest first, from the stored events. The actor and the represented person stay distinct. */
export function eventLines(events: readonly RepaymentEvent[], name: Name): EventLine[] {
  return [...events]
    .sort((a, b) => a.id - b.id)
    .map((e) => {
      const proxy = e.actorMemberId !== e.representedMemberId;
      const text = e.action === 'reversal.apply' ? `${VERBS[e.action]}. The payment no longer counts.` : `${name(e.actorMemberId)} ${VERBS[e.action]}`;
      return { text, onBehalfOf: proxy ? name(e.representedMemberId) : null, at: e.actedAt, action: e.action, reason: e.reason };
    });
}

/** The short label shown on a repayment the trip owner recorded alone. Never "confirmed". */
export const OWNER_ATTESTED_LABEL = 'Recorded by trip owner';
/** The plain sentence that goes with the label. */
export const OWNER_ATTESTED_NOTE = 'Recorded by the trip owner. It was not independently confirmed by the other person.';
export const isOwnerAttested = (r: Pick<Repayment, 'confirmationBasis'>): boolean => r.confirmationBasis === 'owner_attested';

/** "Asha → Ravi" with both names, for a repayment. */
export const directionText = (r: Pick<Repayment, 'fromMemberId' | 'toMemberId'>, name: Name): string => `${name(r.fromMemberId)} paid ${name(r.toMemberId)}`;

/** The repayment's own status, plus a note when an applied correction means it no longer counts. */
export function effectiveStatusNote(r: Repayment, reversals: readonly RepaymentReversal[]): string | null {
  if (r.status !== 'confirmed') return null;
  const mine = reversals.filter((v) => v.repaymentId === r.id);
  if (mine.some((v) => v.status === 'applied')) return 'Corrected: this payment no longer counts in the balances.';
  const open = mine.find((v) => v.status === 'requested' || v.status === 'override_proposed');
  return open ? 'A correction has been requested. It counts until the correction is agreed.' : null;
}

/** Does the repayment currently count in the official balances? Confirmed and not corrected. */
export const countsInBalances = (r: Repayment, reversals: readonly RepaymentReversal[]): boolean => r.status === 'confirmed' && !reversals.some((v) => v.repaymentId === r.id && v.status === 'applied');
