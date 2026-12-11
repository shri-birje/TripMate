import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { runCoverCleanup, type CleanupClient } from './coverCleanup';
import { deleteTrip, getDeletionEligibility, TripDeletionError, type DeleteResult, type DeletionClient, type DeletionEligibility } from './tripDeletionService';
import { tripsKey } from './tripApi';

const client = supabase as unknown as (DeletionClient & CleanupClient) | null;

export const deletionEligibilityKey = (userId: string | null, tripId: string) => ['trip-deletion', userId, tripId] as const;

/** Asks the database whether this trip may be deleted, and why not. Read-only; fetched when the section opens and again before the dialog. */
export function useDeletionEligibility(tripId: string, enabled: boolean) {
  const userId = useUserId();
  return useQuery<DeletionEligibility, TripDeletionError>({
    queryKey: deletionEligibilityKey(userId, tripId),
    enabled: enabled && userId !== null && client !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () => getDeletionEligibility(client!, tripId),
  });
}

interface Vars { tripId: string; confirmName: string | null }

/**
 * Deletes the trip, then (as a SEPARATE step) removes its stored cover photographs and refreshes everything that could still show it: the trip
 * lists (Home, Archived, search), Insights, spending trends and budgets (all read from the trips and their per-trip data), and every cached query
 * that belongs to the trip.
 */
export function useDeleteTrip() {
  const userId = useUserId();
  const qc = useQueryClient();
  return useMutation<DeleteResult, TripDeletionError, Vars>({
    mutationFn: (v) => deleteTrip(client!, v.tripId, v.confirmName),
    onSuccess: (result, v) => {
      // 1. nothing of the trip may stay in memory
      qc.removeQueries({ predicate: (q) => Array.isArray(q.queryKey) && q.queryKey.length >= 3 && q.queryKey[1] === userId && q.queryKey[2] === v.tripId });
      void qc.invalidateQueries({ queryKey: tripsKey(userId) });
      // 2. everything built from many trips is re-read (Insights, trends, budgets, summaries)
      void qc.invalidateQueries({ predicate: (q) => Array.isArray(q.queryKey) && q.queryKey[1] === userId });
      // 3. the cover files, after the commit, independently: a failure here never undoes or hides the deletion; it is retried by the sweep
      if (client && result.cleanupPaths.length > 0) void runCoverCleanup(client, result.cleanupPaths);
    },
  });
}

/** Retries any cover clean-up left over (offline or closed right after a deletion). One cheap read when Home opens; usually empty. */
export function useCoverCleanupSweep() {
  const userId = useUserId();
  const ran = useRef<string | null>(null);
  useEffect(() => {
    if (!client || !userId || ran.current === userId) return;
    ran.current = userId;
    void runCoverCleanup(client);
  }, [userId]);
}
