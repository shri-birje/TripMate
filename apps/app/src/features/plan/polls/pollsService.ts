import { PollInputSchema, isValidTripId, type PollResultRow } from '@tripmate/core';

/**
 * Group polls (M9): the service layer. Every write is one database function (create_poll, cast_vote, close_poll); the database decides who may
 * vote or close, and the app only ever votes as the signed-in person. Messages are fixed sentences; raw database text is never shown.
 */
interface PgError { code?: string | undefined; message?: string | undefined; details?: string | undefined }
type Reply = PromiseLike<{ data: unknown; error: PgError | null }>;

export interface PollsClient {
  rpc(fn: string, args: Record<string, unknown>): Reply;
}

export type PollsErrorKind = 'closed' | 'archived' | 'unavailable' | 'not_found' | 'not_allowed' | 'invalid' | 'limit' | 'network' | 'setup' | 'unknown';

export const POLL_MESSAGES: Record<PollsErrorKind, string> = {
  closed: 'This poll has just been closed, so votes can no longer change. The latest results are shown.',
  archived: 'This trip is archived, so polls are read-only. Restore the trip to make changes.',
  unavailable: "We couldn't open this trip. It may have been removed, or you may not be a member.",
  not_found: 'That poll or option is no longer available. The list has been refreshed.',
  not_allowed: 'Only the person who created the poll or a trip admin can close it.',
  invalid: 'Please check the question and options and try again.',
  limit: 'This trip has reached its limit of 100 polls.',
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Polls aren't set up on the server yet. The database update for planning still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
};

export class PollsError extends Error {
  constructor(public readonly kind: PollsErrorKind) {
    super(POLL_MESSAGES[kind]);
    this.name = 'PollsError';
  }
}

/** Maps a database error (the token is the exception text) to a kind. */
export function toPollsError(error: PgError): PollsError {
  const text = `${error.message ?? ''}`;
  const code = error.code ?? '';
  if (/poll_closed/.test(text)) return new PollsError('closed');
  if (/trip_archived/.test(text)) return new PollsError('archived');
  if (/trip_not_found|not_authenticated/.test(text) || code === '22P02') return new PollsError('unavailable');
  if (/poll_not_found|option_not_found|\bnot_found\b/.test(text)) return new PollsError('not_found');
  if (/not_allowed/.test(text)) return new PollsError('not_allowed');
  if (/invalid_options|invalid_request/.test(text) || code === '23514') return new PollsError('invalid');
  if (/limit_reached/.test(text)) return new PollsError('limit');
  if (['PGRST202', '42883'].includes(code)) return new PollsError('setup');
  if (/failed to fetch|network request failed|load failed|networkerror/i.test(text)) return new PollsError('network');
  return new PollsError('unknown');
}

async function call(client: PollsClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  let reply: Awaited<Reply>;
  try {
    reply = await client.rpc(fn, args);
  } catch (e) {
    throw toPollsError({ message: e instanceof Error ? e.message : '' });
  }
  if (reply.error) throw toPollsError(reply.error);
  return reply.data;
}

const isResult = (v: unknown): v is PollResultRow =>
  typeof v === 'object' && v !== null && typeof (v as PollResultRow).poll_id === 'string' && Array.isArray((v as PollResultRow).options);

function asResult(data: unknown): PollResultRow {
  if (!isResult(data)) throw new PollsError('unknown');
  return data;
}

/** Open polls first, then closed; newest first inside each group (the database already sends newest first, so the sort is stable). */
export function sortPolls(polls: readonly PollResultRow[]): PollResultRow[] {
  const rank = (p: PollResultRow) => (p.status === 'open' ? 0 : 1);
  return polls
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || (a.p.created_at < b.p.created_at ? 1 : a.p.created_at > b.p.created_at ? -1 : a.i - b.i))
    .map((x) => x.p);
}

function requireTrip(tripId: unknown): string {
  if (!isValidTripId(tripId)) throw new PollsError('unavailable');
  return tripId;
}

export async function listPolls(client: PollsClient, tripId: unknown): Promise<PollResultRow[]> {
  const id = requireTrip(tripId);
  const data = await call(client, 'list_trip_polls', { p_trip_id: id });
  if (data === null || data === undefined) return [];
  if (!Array.isArray(data)) throw new PollsError('unknown');
  return sortPolls(data.filter(isResult));
}

/** Validates with the shared rules first (blank rows are ignored, so an empty extra row is not an error), then creates. */
export function checkPollInput(question: string, options: readonly string[]): { ok: true; question: string; options: string[] } | { ok: false; question?: string; options?: string } {
  const filled = options.map((o) => o.trim()).filter((o) => o !== '');
  const parsed = PollInputSchema.safeParse({ question, options: filled });
  if (parsed.success) return { ok: true, question: parsed.data.question, options: parsed.data.options };
  const out: { question?: string; options?: string } = {};
  for (const issue of parsed.error.issues) {
    if (issue.path[0] === 'question' && !out.question) out.question = issue.message;
    if (issue.path[0] === 'options' && !out.options) out.options = issue.message;
  }
  return { ok: false, ...out };
}

export interface CreatePollVars { tripId: string; question: string; options: readonly string[] }

export async function createPoll(client: PollsClient, v: CreatePollVars): Promise<void> {
  const id = requireTrip(v.tripId);
  const checked = checkPollInput(v.question, v.options);
  if (!checked.ok) throw new PollsError('invalid');
  await call(client, 'create_poll', { p_trip_id: id, p_question: checked.question, p_options: checked.options });
}

export interface VoteVars { tripId: string; pollId: string; optionId: string }

export async function castVote(client: PollsClient, v: VoteVars): Promise<PollResultRow> {
  return asResult(await call(client, 'cast_vote', { p_trip_id: requireTrip(v.tripId), p_poll_id: v.pollId, p_option_id: v.optionId }));
}

export interface ClosePollVars { tripId: string; pollId: string }

export async function closePoll(client: PollsClient, v: ClosePollVars): Promise<PollResultRow> {
  return asResult(await call(client, 'close_poll', { p_trip_id: requireTrip(v.tripId), p_poll_id: v.pollId }));
}
