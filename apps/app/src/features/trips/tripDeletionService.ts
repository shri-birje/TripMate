import { isRateLimited, RATE_LIMITED_MESSAGE } from '../../lib/rateLimit';

/**
 * Permanent trip deletion (migration #30, docs/TRIP_DELETION_DESIGN.md). The DATABASE decides who may delete and when; this module only asks, explains
 * the refusal in plain words, and sends the confirmation. Nothing here is trusted by the server.
 */
export type DeletionBlocker =
  | 'not_owner' | 'trip_archived' | 'collaborative_history' | 'pending_repayments' | 'pending_reversals' | 'pending_join_requests' | 'unsettled_balances' | 'unsupported_data';

export interface DeletionEligibility {
  eligible: boolean;
  blockers: DeletionBlocker[];
  hasData: boolean;
  expenseCount: number;
  repaymentCount: number;
  guestCount: number;
  planItemCount: number;
  budgetSet: boolean;
}

export type DeletionErrorKind = 'unavailable' | 'not_owner' | 'not_deletable' | 'name' | 'rate' | 'network' | 'setup' | 'unknown';

export const DELETION_MESSAGES: Record<DeletionErrorKind, string> = {
  unavailable: 'This trip is no longer available. It may already have been deleted.',
  not_owner: 'Only the person who created this trip can delete it.',
  not_deletable: "This trip can't be deleted right now. Its situation changed; reload to see why.",
  name: 'The name you typed does not match the trip name.',
  rate: RATE_LIMITED_MESSAGE,
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Deleting trips isn't set up on the server yet. The database update for it still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
};

export class TripDeletionError extends Error {
  constructor(public readonly kind: DeletionErrorKind, message: string, public readonly blockers: DeletionBlocker[] = []) {
    super(message);
    this.name = 'TripDeletionError';
  }
}

export const BLOCKER_TEXT: Record<DeletionBlocker, string> = {
  not_owner: 'Only the person who created this trip can delete it.',
  trip_archived: 'Restore this trip first. An archived trip is never deleted directly.',
  collaborative_history: 'More than one person has been on this trip, so its money history is kept for everyone. Archive it instead.',
  pending_repayments: 'A repayment is still waiting for a response. Finish or cancel it first.',
  pending_reversals: 'A correction to a repayment is still open. Finish it first.',
  pending_join_requests: 'Someone has asked to join this trip. Approve or decline the request first.',
  unsettled_balances: 'Someone still owes money on this trip, or is owed it. Settle up first, or archive the trip to keep the record.',
  unsupported_data: "This trip holds data that can't be deleted automatically. Archive it instead.",
};

const KNOWN = new Set<string>(Object.keys(BLOCKER_TEXT));
const asBlockers = (v: unknown): DeletionBlocker[] => (Array.isArray(v) ? v.filter((x): x is DeletionBlocker => typeof x === 'string' && KNOWN.has(x)) : []);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function parseEligibility(row: unknown): DeletionEligibility | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.eligible !== 'boolean') return null;
  return { eligible: r.eligible, blockers: asBlockers(r.blockers), hasData: r.has_data === true, expenseCount: num(r.expense_count), repaymentCount: num(r.repayment_count), guestCount: num(r.guest_count), planItemCount: num(r.plan_item_count), budgetSet: r.budget_set === true };
}

/** The reason lines to show, in the order they matter. Archive is offered only for an active trip the person administers (the existing archive rules). */
export function deletionAdvice(e: DeletionEligibility, opts: { archived: boolean; isAdmin: boolean }): { reasons: string[]; offerArchive: boolean } {
  const reasons = e.blockers.map((b) => BLOCKER_TEXT[b]);
  const offerArchive = !opts.archived && opts.isAdmin && e.blockers.some((b) => b !== 'trip_archived' && b !== 'not_owner');
  return { reasons, offerArchive };
}

/** The warning shown before deleting. The wording follows what is actually stored, and mentions planning only when the trip has some. */
export function deletionWarning(name: string, e: Pick<DeletionEligibility, 'hasData' | 'planItemCount'>): string {
  if (!e.hasData) return `Delete "${name}"? This trip will be permanently removed.`;
  const base = `Delete "${name}"? This will permanently delete this trip and its associated expenses, budgets and other trip data. This action cannot be undone.`;
  return e.planItemCount > 0 ? `${base} Its plan (itinerary, packing lists, tasks and polls) is deleted too.` : base;
}

/** Exact, case-sensitive match, as stored. Leading or trailing spaces in the box do not count against the person. */
export const nameMatches = (typed: string, name: string): boolean => typed.trim() === name.trim() && name.trim().length > 0;

interface PgError { message?: string; code?: string; details?: string | null; status?: number }
export interface DeletionClient {
  rpc(fn: 'get_trip_deletion_eligibility' | 'delete_trip', args: Record<string, unknown>): PromiseLike<{ data: unknown; error: PgError | null }>;
}

const isNetwork = (m: string) => /failed to fetch|network request failed|load failed|networkerror|aborted/i.test(m);

export function toDeletionError(error: PgError): TripDeletionError {
  const text = `${error.message ?? ''}`;
  const code = error.code ?? '';
  if (code === '28000' || text.includes('not_authenticated')) return new TripDeletionError('unavailable', 'Please sign in again to continue.');
  if (text.includes('trip_not_found')) return new TripDeletionError('unavailable', DELETION_MESSAGES.unavailable);
  if (text.includes('not_owner')) return new TripDeletionError('not_owner', DELETION_MESSAGES.not_owner);
  if (text.includes('confirm_name_mismatch')) return new TripDeletionError('name', DELETION_MESSAGES.name);
  if (text.includes('not_deletable')) return new TripDeletionError('not_deletable', DELETION_MESSAGES.not_deletable, asBlockers((error.details ?? '').split(',')));
  if (isRateLimited(error)) return new TripDeletionError('rate', DELETION_MESSAGES.rate);
  if (['PGRST202', '42883'].includes(code)) return new TripDeletionError('setup', DELETION_MESSAGES.setup);
  if (isNetwork(text)) return new TripDeletionError('network', DELETION_MESSAGES.network);
  return new TripDeletionError('unknown', DELETION_MESSAGES.unknown);
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export async function getDeletionEligibility(client: DeletionClient, tripId: string): Promise<DeletionEligibility> {
  if (!isUuid(tripId)) throw new TripDeletionError('unavailable', DELETION_MESSAGES.unavailable);
  let reply;
  try {
    reply = await client.rpc('get_trip_deletion_eligibility', { p_trip_id: tripId });
  } catch (e) {
    throw new TripDeletionError(isNetwork(e instanceof Error ? e.message : '') ? 'network' : 'unknown', isNetwork(e instanceof Error ? e.message : '') ? DELETION_MESSAGES.network : DELETION_MESSAGES.unknown);
  }
  if (reply.error) throw toDeletionError(reply.error);
  const row = Array.isArray(reply.data) ? reply.data[0] : reply.data;
  const parsed = parseEligibility(row);
  if (!parsed) throw new TripDeletionError('unknown', DELETION_MESSAGES.unknown);
  return parsed;
}

export interface DeleteResult {
  /** The cover files to remove from Storage now that the database deletion has committed. */
  cleanupPaths: string[];
  /** True when the trip was already gone (a repeated or racing request): treated as success. */
  alreadyGone: boolean;
}

/** Deletes the trip. A "trip not found" answer to OUR OWN attempt means it is already gone (double tap, retry, another tab): success, not an error. */
export async function deleteTrip(client: DeletionClient, tripId: string, confirmName: string | null): Promise<DeleteResult> {
  if (!isUuid(tripId)) throw new TripDeletionError('unavailable', DELETION_MESSAGES.unavailable);
  let reply;
  try {
    reply = await client.rpc('delete_trip', { p_trip_id: tripId, p_confirm_name: confirmName });
  } catch (e) {
    throw new TripDeletionError(isNetwork(e instanceof Error ? e.message : '') ? 'network' : 'unknown', isNetwork(e instanceof Error ? e.message : '') ? DELETION_MESSAGES.network : DELETION_MESSAGES.unknown);
  }
  if (reply.error) {
    const e = toDeletionError(reply.error);
    if (e.kind === 'unavailable') return { cleanupPaths: [], alreadyGone: true };
    throw e;
  }
  const row = (Array.isArray(reply.data) ? reply.data[0] : reply.data) as { deleted?: boolean; cleanup_paths?: unknown } | null;
  if (!row || row.deleted !== true) throw new TripDeletionError('unknown', DELETION_MESSAGES.unknown);
  const paths = Array.isArray(row.cleanup_paths) ? row.cleanup_paths.filter((p): p is string => typeof p === 'string') : [];
  return { cleanupPaths: paths, alreadyGone: false };
}
