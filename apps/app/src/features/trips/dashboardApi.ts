import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { actionItems, combineActionCounts, type CombinedActionCount, type TripActionResult } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { retryRead as retryRepaymentRead } from './expenseQueries';
import { repaymentsQueryOptions, reversalsQueryOptions } from './repaymentQueries';
import type { RepaymentClient } from './repaymentService';
import { readTripsWithPendingItems, type PendingClient } from './homePending';
import { tripDetailsKey } from './tripDetailsApi';
import { getTripDetails, type TripDetailsClient } from './tripDetailsService';

const repaymentClient = supabase as unknown as RepaymentClient | null;
const detailsClient = supabase as unknown as TripDetailsClient | null;

/**
 * "Waiting for you" across the person's trips (client-side aggregation, D7). The count of items a person can answer is a function of that trip's
 * PENDING repayments and OPEN corrections only, so the work is split in two:
 *
 *   1. ONE small request for all trips at once asks which trips have a pending repayment or an open correction (just the trip ids; row-level
 *      security already limits it to the person's own trips). That is two requests whatever the number of trips.
 *   2. Only the trips that appear in it (usually none or a few) are read in full, through the same cached queries the trip screens use, and counted
 *      with the same rules.
 *
 * A trip without pending items counts exactly 0 (nothing to answer), so it needs no further request. The result still says plainly whether EVERY
 * trip could be read: if the first request or any needed trip fails, `combined.complete` is false and the screen shows "could not load" with a
 * retry, never a smaller number as if it were the total.
 */
/** Home's figures are re-read at most this often when the person returns to Home; mutations still invalidate them at once. */
const HOME_COUNT_STALE_MS = 120_000;
const pendingClient = supabase as unknown as PendingClient | null;

export const homePendingKey = (userId: string | null) => ['home-pending', userId] as const;

export function useActionCountsAcrossTrips(tripIds: readonly string[]) {
  const userId = useUserId();
  const enabled = userId !== null && repaymentClient !== null && detailsClient !== null && pendingClient !== null;
  const pending = useQuery({
    queryKey: homePendingKey(userId),
    queryFn: () => readTripsWithPendingItems(pendingClient!),
    enabled,
    staleTime: HOME_COUNT_STALE_MS,
    retry: 1,
  });
  const needed = useMemo(() => (pending.data ? tripIds.filter((id) => pending.data!.has(id)) : []), [pending.data, tripIds]);
  const details = useQueries({
    queries: needed.map((id) => ({ queryKey: tripDetailsKey(userId, id), queryFn: () => getTripDetails(detailsClient!, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: 1 })),
  });
  const repayments = useQueries({ queries: needed.map((id) => ({ ...repaymentsQueryOptions(repaymentClient!, userId, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: retryRepaymentRead })) });
  const reversals = useQueries({ queries: needed.map((id) => ({ ...reversalsQueryOptions(repaymentClient!, userId, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: retryRepaymentRead })) });

  const loading = (pending.isPending && !pending.isError) || [...details, ...repayments, ...reversals].some((q) => q.isPending && !q.isError);
  const results: TripActionResult[] = useMemo(
    () =>
      tripIds.map((tripId) => {
        if (!pending.data) return { tripId, ok: false as const };
        const i = needed.indexOf(tripId);
        if (i < 0) return { tripId, ok: true as const, count: 0 }; // nothing pending on this trip: nothing to answer
        const d = details[i];
        const r = repayments[i];
        const v = reversals[i];
        if (!d?.data || !r?.data || !v?.data) return { tripId, ok: false as const };
        return { tripId, ok: true as const, count: actionItems({ details: d.data, userId }, r.data, v.data).count };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tripIds.join(','), userId, pending.dataUpdatedAt, needed.join(','), details.map((q) => q.dataUpdatedAt).join(','), repayments.map((q) => q.dataUpdatedAt).join(','), reversals.map((q) => q.dataUpdatedAt).join(',')],
  );
  const combined: CombinedActionCount = useMemo(() => combineActionCounts(results), [results]);
  const refetch = () => {
    if (pending.isError || pending.data === undefined) void pending.refetch();
    for (const q of [...details, ...repayments, ...reversals]) if (q.isError || q.data === undefined) void q.refetch();
  };
  const retrying = pending.isFetching || [...details, ...repayments, ...reversals].some((q) => q.isFetching);
  return { loading, combined, results, refetch, retrying };
}
