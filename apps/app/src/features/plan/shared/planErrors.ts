import { isRateLimited } from '../../../lib/rateLimit';
/**
 * Shared by the Plan screens (itinerary, packing, tasks, polls): maps the database error tokens of docs/M9_PLANNING.md to a friendly,
 * fixed sentence. Other Plan code may import `planErrorFrom` / `PlanError`.
 *
 *   const { data, error } = await client.rpc('add_activity', args);
 *   if (error) throw planErrorFrom(error);
 *
 * `kind` is stable for screens to branch on ('conflict' => offer "Reload"; 'network' => the result of a write is unknown, retry is safe).
 * No raw database text is ever put into a message.
 */
export interface PlanPgError { code?: string | undefined; message?: string | undefined; details?: string | undefined }

export type PlanErrorKind =
  | 'auth' | 'unavailable' | 'archived' | 'not_found' | 'conflict' | 'not_allowed' | 'invalid_assignee' | 'reorder_mismatch'
  | 'limit' | 'invalid' | 'poll_closed' | 'network' | 'setup' | 'rate_limited' | 'unknown';

export const PLAN_MESSAGES: Record<PlanErrorKind, string> = {
  auth: 'Please sign in again to continue.',
  unavailable: "We couldn't open this trip. It may have been removed, or you may not be a member.",
  archived: 'This trip is archived, so its plan is read-only. Restore the trip to change it.',
  not_found: 'That item is no longer there. Reload to see the latest.',
  conflict: 'Someone else changed this first. Reload to see the latest, then try again.',
  not_allowed: 'Only the person who added this, or a trip admin, can do that.',
  invalid_assignee: 'That person is not an active member of this trip.',
  reorder_mismatch: 'The order changed while you were moving things. Reload to see the latest.',
  limit: 'This trip has reached its limit for this list.',
  invalid: 'Please check the details and try again.',
  poll_closed: 'This poll is closed.',
  rate_limited: "You're doing that a lot. Please wait a minute and try again.",
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Planning isn't set up on the server yet. The database update for planning still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
};

export class PlanError extends Error {
  constructor(public readonly kind: PlanErrorKind, public readonly currentVersion: number | null = null) {
    super(PLAN_MESSAGES[kind]);
    this.name = 'PlanError';
  }
}

const TOKENS: Record<string, PlanErrorKind> = {
  not_authenticated: 'auth', trip_not_found: 'unavailable', trip_archived: 'archived', not_found: 'not_found', poll_not_found: 'not_found',
  option_not_found: 'not_found', version_conflict: 'conflict', not_allowed: 'not_allowed', invalid_assignee: 'invalid_assignee',
  reorder_mismatch: 'reorder_mismatch', limit_reached: 'limit', invalid_request: 'invalid', invalid_template: 'invalid', invalid_options: 'invalid', poll_closed: 'poll_closed',
};

export function planErrorFrom(error: PlanPgError | unknown): PlanError {
  if (error instanceof PlanError) return error;
  const e = (error ?? {}) as PlanPgError;
  const code = e.code ?? '';
  const message = (e.message ?? '').trim();
  const text = `${message} ${e.details ?? ''}`;
  const token = Object.keys(TOKENS).find((t) => message === t || new RegExp(`(^|[^a-z_])${t}([^a-z_]|$)`).test(message));
  if (token) {
    const cur = token === 'version_conflict' ? Number(/\d+/.exec(e.details ?? '')?.[0]) : NaN;
    return new PlanError(TOKENS[token]!, Number.isFinite(cur) ? cur : null);
  }
  if (isRateLimited(e)) return new PlanError('rate_limited');
  if (['PGRST202', '42883', 'PGRST205', '42P01'].includes(code)) return new PlanError('setup');
  if (code === '23514') return new PlanError('invalid');
  if (code === '28000' || code === '42501') return new PlanError('auth');
  if (/failed to fetch|network request failed|load failed|networkerror/i.test(text)) return new PlanError('network');
  return new PlanError('unknown');
}
