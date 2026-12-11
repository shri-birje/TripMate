import { describe, expect, it } from 'vitest';
import type { PollResultRow } from '@tripmate/core';
import { PollsError, POLL_MESSAGES, castVote, checkPollInput, closePoll, createPoll, listPolls, sortPolls, toPollsError, type PollsClient } from './pollsService';

const TRIP = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const poll = (id: string, status: 'open' | 'closed', at: string): PollResultRow => ({
  poll_id: id, question: id, status, created_by: 'u', created_at: at, closed_at: null,
  options: [{ option_id: 'a', label: 'A', position: 0, votes: 0 }, { option_id: 'b', label: 'B', position: 1, votes: 0 }],
  total_votes: 0, my_option_id: null, eligible_voters: 2, eligible_voted: 0,
});
const fake = (data: unknown, error: { code?: string; message?: string } | null = null) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client: PollsClient = { rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data, error }); } };
  return { client, calls };
};

describe('polls service', () => {
  it('maps database tokens to fixed sentences', () => {
    expect(toPollsError({ message: 'poll_closed' }).kind).toBe('closed');
    expect(toPollsError({ message: 'trip_archived' }).kind).toBe('archived');
    expect(toPollsError({ message: 'trip_not_found' }).kind).toBe('unavailable');
    expect(toPollsError({ message: 'poll_not_found' }).kind).toBe('not_found');
    expect(toPollsError({ message: 'option_not_found' }).kind).toBe('not_found');
    expect(toPollsError({ message: 'not_allowed' }).kind).toBe('not_allowed');
    expect(toPollsError({ message: 'invalid_options' }).kind).toBe('invalid');
    expect(toPollsError({ message: 'limit_reached' }).kind).toBe('limit');
    expect(toPollsError({ message: 'Failed to fetch' }).kind).toBe('network');
    const e = toPollsError({ message: 'secret internal detail' });
    expect(e.kind).toBe('unknown');
    expect(e.message).toBe(POLL_MESSAGES.unknown);
  });
  it('sorts open first, newest first inside each group', () => {
    const s = sortPolls([poll('c1', 'closed', '2026-12-03'), poll('o1', 'open', '2026-12-01'), poll('o2', 'open', '2026-12-02'), poll('c2', 'closed', '2026-12-04')]);
    expect(s.map((p) => p.poll_id)).toEqual(['o2', 'o1', 'c2', 'c1']);
  });
  it('lists through list_trip_polls and tolerates null', async () => {
    const f = fake([poll('x', 'open', '2026-12-01')]);
    expect((await listPolls(f.client, TRIP)).length).toBe(1);
    expect(f.calls[0]).toEqual({ fn: 'list_trip_polls', args: { p_trip_id: TRIP } });
    expect(await listPolls(fake(null).client, TRIP)).toEqual([]);
  });
  it('rejects a malformed trip id without calling the server', async () => {
    const f = fake([]);
    await expect(listPolls(f.client, 'nope')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(f.calls.length).toBe(0);
  });
  it('validates options: blank rows ignored, minimum, duplicates, maximum', () => {
    expect(checkPollInput('Where?', ['Goa', '', ' Hampi ']).ok).toBe(true);
    expect(checkPollInput('Where?', ['Goa', '']).ok).toBe(false);
    expect(checkPollInput('', ['A', 'B'])).toMatchObject({ ok: false, question: 'Ask a question' });
    expect(checkPollInput('Q', ['Goa', 'goa'])).toMatchObject({ ok: false, options: 'Options must be different' });
    expect(checkPollInput('Q', Array.from({ length: 11 }, (_, i) => `o${i}`))).toMatchObject({ ok: false, options: 'At most 10 options' });
  });
  it('creates with trimmed named args and refuses invalid input locally', async () => {
    const f = fake(poll('n', 'open', '2026-12-01'));
    await createPoll(f.client, { tripId: TRIP, question: '  Where? ', options: ['Goa ', '', 'Hampi'] });
    expect(f.calls[0]).toEqual({ fn: 'create_poll', args: { p_trip_id: TRIP, p_question: 'Where?', p_options: ['Goa', 'Hampi'] } });
    await expect(createPoll(f.client, { tripId: TRIP, question: 'Q', options: ['only'] })).rejects.toBeInstanceOf(PollsError);
    expect(f.calls.length).toBe(1);
  });
  it('votes and closes with named args, returns the result, surfaces poll_closed', async () => {
    const r = poll('p', 'open', '2026-12-01');
    const f = fake(r);
    expect(await castVote(f.client, { tripId: TRIP, pollId: 'p', optionId: 'a' })).toEqual(r);
    expect(f.calls[0]).toEqual({ fn: 'cast_vote', args: { p_trip_id: TRIP, p_poll_id: 'p', p_option_id: 'a' } });
    await closePoll(f.client, { tripId: TRIP, pollId: 'p' });
    expect(f.calls[1]!.fn).toBe('close_poll');
    await expect(castVote(fake(null, { message: 'poll_closed' }).client, { tripId: TRIP, pollId: 'p', optionId: 'a' })).rejects.toMatchObject({ kind: 'closed' });
    await expect(castVote(fake('garbage').client, { tripId: TRIP, pollId: 'p', optionId: 'a' })).rejects.toMatchObject({ kind: 'unknown' });
  });
});
