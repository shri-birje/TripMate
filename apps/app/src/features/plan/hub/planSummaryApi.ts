import { useQuery } from '@tanstack/react-query';
import type { TripPlanSummary } from '@tripmate/core';
import { supabase } from '../../../lib/supabase';
import { todayIso } from '../../../lib/today';
import { useUserId } from '../../auth/AuthProvider';
import { getPlanSummary, type ItineraryClient } from '../itinerary/itineraryService';
import { PlanError } from '../shared/planErrors';

const client = supabase as unknown as ItineraryClient | null;

/** Cache key of the Plan summary. Every Plan write (any feature) should `invalidateQueries({ queryKey: planSummaryKeyPrefix(tripId) })`. */
export const planSummaryKey = (userId: string | null, tripId: string) => ['plan-summary', userId, tripId] as const;
export const planSummaryKeyPrefix = (_tripId: string) => ['plan-summary'] as const;

/** The Plan hub summary (counts for the four cards). Keyed by user so accounts never share a cache. */
export function usePlanSummary(tripId: string) {
  const userId = useUserId();
  return useQuery<TripPlanSummary, PlanError>({
    queryKey: planSummaryKey(userId, tripId),
    queryFn: () => getPlanSummary(client!, tripId, todayIso()),
    enabled: userId !== null && client !== null,
    staleTime: 5_000,
    retry: (count, e) => e.kind === 'network' && count < 1,
  });
}
