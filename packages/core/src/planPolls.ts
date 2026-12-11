import { z } from 'zod';

/** Poll rules (M9). Mirrors trip_polls / trip_poll_options / trip_poll_votes. */
export const POLL_LIMITS = { question: 200, label: 100, minOptions: 2, maxOptions: 10, perTrip: 100 } as const;

export const PollInputSchema = z.object({
  question: z.string().trim().min(1, 'Ask a question').max(POLL_LIMITS.question, `Keep it under ${POLL_LIMITS.question + 1} characters`),
  options: z.array(z.string().trim().min(1, 'Option cannot be blank').max(POLL_LIMITS.label))
    .min(POLL_LIMITS.minOptions, 'Add at least 2 options').max(POLL_LIMITS.maxOptions, 'At most 10 options')
    .refine((o) => new Set(o.map((x) => x.toLowerCase())).size === o.length, 'Options must be different'),
});
export type PollInput = z.output<typeof PollInputSchema>;

/** The jsonb returned by create/cast/close/get_poll_results and each element of list_trip_polls. */
export interface PollResultRow {
  poll_id: string; question: string; status: 'open' | 'closed'; created_by: string; created_at: string; closed_at: string | null;
  options: { option_id: string; label: string; position: number; votes: number }[];
  total_votes: number; my_option_id: string | null; eligible_voters: number; eligible_voted: number;
}

/**
 * Whole-number percentages that always sum to 100 (largest-remainder method; ties go to the earlier option). All zero votes -> all 0.
 */
export function votePercentages(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= 0) return counts.map(() => 0);
  const base = counts.map((c) => Math.floor((c * 100) / total));
  let left = 100 - base.reduce((a, b) => a + b, 0);
  const order = counts.map((c, i) => ({ i, rem: (c * 100) % total })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) { if (left <= 0) break; base[i] = base[i]! + 1; left -= 1; }
  return base;
}

/** Winning option ids (all tied leaders; empty when nobody voted). */
export function leadingOptions(options: readonly { option_id: string; votes: number }[]): string[] {
  const max = Math.max(0, ...options.map((o) => o.votes));
  return max === 0 ? [] : options.filter((o) => o.votes === max).map((o) => o.option_id);
}

/** Display model: counts, percentages (sum 100), leaders and participation of the CURRENT eligible members (0..100, integer). */
export function pollView(r: PollResultRow) {
  const pct = votePercentages(r.options.map((o) => o.votes));
  const leaders = new Set(leadingOptions(r.options));
  return {
    options: r.options.map((o, i) => ({ ...o, percent: pct[i]!, isLeading: leaders.has(o.option_id), isMine: o.option_id === r.my_option_id })),
    totalVotes: r.total_votes,
    participationPercent: participationPercent(r.eligible_voted, r.eligible_voters),
    awaitingMyVote: r.status === 'open' && r.my_option_id === null,
  };
}

export function participationPercent(voted: number, eligible: number): number {
  if (eligible <= 0) return 0;
  return Math.min(100, Math.floor((voted * 100) / eligible));
}

/** Who may vote: an ACTIVE member with a login (guests have none). */
export function isEligibleVoter(m: { user_id: string | null; status: string }): boolean {
  return m.user_id !== null && m.status === 'active';
}
export function eligibleVoterCount(members: readonly { user_id: string | null; status: string }[]): number {
  return members.filter(isEligibleVoter).length;
}
export function canVote(poll: Pick<PollResultRow, 'status'>, tripArchived: boolean, member: { user_id: string | null; status: string } | null): boolean {
  return poll.status === 'open' && !tripArchived && member !== null && isEligibleVoter(member);
}
export function canClosePoll(poll: Pick<PollResultRow, 'status' | 'created_by'>, tripArchived: boolean, uid: string, role: 'admin' | 'member'): boolean {
  return poll.status === 'open' && !tripArchived && (poll.created_by === uid || role === 'admin');
}
