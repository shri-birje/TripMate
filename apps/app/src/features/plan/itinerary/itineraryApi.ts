import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActivityInput, ActivityRow } from '@tripmate/core';
import { supabase } from '../../../lib/supabase';
import { useUserId } from '../../auth/AuthProvider';
import { PlanError } from '../shared/planErrors';
import {
  addActivity, deleteActivity, listActivities, reorderActivities, setActivityCompleted, updateActivity, type ItineraryClient,
} from './itineraryService';

const client = supabase as unknown as ItineraryClient | null;
export const itineraryKey = (userId: string | null, tripId: string) => ['plan-itinerary', userId, tripId] as const;

export function useActivities(tripId: string) {
  const userId = useUserId();
  return useQuery<ActivityRow[], PlanError>({
    queryKey: itineraryKey(userId, tripId),
    queryFn: () => listActivities(client!, tripId),
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
    retry: (count, e) => e.kind === 'network' && count < 1,
  });
}

/**
 * All itinerary writes. After EVERY attempt (success or refusal) the list and the Plan summary are re-read, so the screen shows what the
 * database really holds. Nothing is patched into the cache by guesswork.
 */
export function useActivityMutations(tripId: string) {
  const userId = useUserId();
  const qc = useQueryClient();
  const settle = () => Promise.all([qc.invalidateQueries({ queryKey: itineraryKey(userId, tripId) }), qc.invalidateQueries({ queryKey: ['plan-summary'] })]);
  const opts = { onSettled: settle };
  return {
    add: useMutation<ActivityRow, PlanError, ActivityInput>({ mutationFn: (i) => addActivity(client!, tripId, i), ...opts }),
    update: useMutation<ActivityRow, PlanError, { id: string; version: number; input: ActivityInput }>({ mutationFn: (v) => updateActivity(client!, tripId, v.id, v.version, v.input), ...opts }),
    remove: useMutation<void, PlanError, string>({ mutationFn: (id) => deleteActivity(client!, tripId, id), ...opts }),
    complete: useMutation<ActivityRow, PlanError, { id: string; completed: boolean }>({ mutationFn: (v) => setActivityCompleted(client!, tripId, v.id, v.completed), ...opts }),
    reorder: useMutation<ActivityRow[], PlanError, { date: string; ids: string[] }>({ mutationFn: (v) => reorderActivities(client!, tripId, v.date, v.ids), ...opts }),
  };
}
