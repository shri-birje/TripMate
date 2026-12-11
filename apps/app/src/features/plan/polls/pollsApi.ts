import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PollResultRow } from '@tripmate/core';
import { supabase } from '../../../lib/supabase';
import { useUserId } from '../../auth/AuthProvider';
import { PollsError, castVote, closePoll, createPoll, listPolls, type ClosePollVars, type CreatePollVars, type PollsClient, type VoteVars } from './pollsService';

const client = supabase as unknown as PollsClient | null;

export const pollsKey = (userId: string | null, tripId: string) => ['plan-polls', userId, tripId] as const;

export function usePolls(tripId: string) {
  const userId = useUserId();
  return useQuery<PollResultRow[], PollsError>({
    queryKey: pollsKey(userId, tripId),
    queryFn: () => listPolls(client!, tripId),
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
    retry: (count, error) => error.kind === 'network' && count < 1,
  });
}

/** After any write the poll list and the Plan hub summary are re-read (even after an error: the poll may have been closed meanwhile). */
function useRefresh(tripId: string) {
  const qc = useQueryClient();
  const userId = useUserId();
  return () => Promise.all([qc.invalidateQueries({ queryKey: pollsKey(userId, tripId) }), qc.invalidateQueries({ queryKey: ['plan-summary', tripId] })]);
}

export function useCreatePoll(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<void, PollsError, Omit<CreatePollVars, 'tripId'>>({
    mutationFn: (v) => createPoll(client!, { ...v, tripId }),
    onSettled: () => void refresh(),
  });
}

export function useCastVote(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<PollResultRow, PollsError, Omit<VoteVars, 'tripId'>>({
    mutationFn: (v) => castVote(client!, { ...v, tripId }),
    onSettled: () => void refresh(),
  });
}

export function useClosePoll(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<PollResultRow, PollsError, Omit<ClosePollVars, 'tripId'>>({
    mutationFn: (v) => closePoll(client!, { ...v, tripId }),
    onSettled: () => void refresh(),
  });
}
