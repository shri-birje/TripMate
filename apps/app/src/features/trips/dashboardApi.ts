import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { actionItems, combineActionCounts, type CombinedActionCount, type TripActionResult } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { retryRead as retryRepaymentRead } from './expenseQueries';
import { repaymentsQueryOptions, reversalsQueryOptions } from './repaymentQueries';
import type { RepaymentClient } from './repaymentService';
import { tripDetailsKey } from './tripDetailsApi';
import { getTripDetails, type TripDetailsClient } from './tripDetailsService';

const repaymentClient = supabase as unknown as RepaymentClient | null;
const detailsClient = supabase as unknown as TripDetailsClient | null;

/**
 * "Waiting for you" across the person's trips (client-side aggregation, D7). For each trip it reads the trip's people, repayments and
 * corrections (the same cached queries the trip screens use) and counts exactly the items the person can answer there. The result says
 * plainly whether EVERY trip could be read: if any could not, `combined.complete` is false and the screen shows "could not load" with a retry,
 * never a smaller number as if it were the total.
 */
/** Home's per-trip counts are re-read at most this often when the person returns to Home; mutations still invalidate them at once. */
const HOME_COUNT_STALE_MS = 120_000;

export function useActionCountsAcrossTrips(tripIds: readonly string[]) {
  const userId = useUserId();
  const enabled = userId !== null && repaymentClient !== null && detailsClient !== null;
  const details = useQueries({
    queries: tripIds.map((id) => ({ queryKey: tripDetailsKey(userId, id), queryFn: () => getTripDetails(detailsClient!, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: 1 })),
  });
  const repayments = useQueries({ queries: tripIds.map((id) => ({ ...repaymentsQueryOptions(repaymentClient!, userId, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: retryRepaymentRead })) });
  const reversals = useQueries({ queries: tripIds.map((id) => ({ ...reversalsQueryOptions(repaymentClient!, userId, id), enabled, staleTime: HOME_COUNT_STALE_MS, retry: retryRepaymentRead })) });

  const loading = [...details, ...repayments, ...reversals].some((q) => q.isPending && !q.isError);
  const results: TripActionResult[] = useMemo(
    () =>
      tripIds.map((tripId, i) => {
        const d = details[i];
        const r = repayments[i];
        const v = reversals[i];
        if (!d?.data || !r?.data || !v?.data) return { tripId, ok: false as const };
        return { tripId, ok: true as const, count: actionItems({ details: d.data, userId }, r.data, v.data).count };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tripIds.join(','), userId, details.map((q) => q.dataUpdatedAt).join(','), repayments.map((q) => q.dataUpdatedAt).join(','), reversals.map((q) => q.dataUpdatedAt).join(',')],
  );
  const combined: CombinedActionCount = useMemo(() => combineActionCounts(results), [results]);
  const refetch = () => {
    for (const q of [...details, ...repayments, ...reversals]) if (q.isError || q.data === undefined) void q.refetch();
  };
  const retrying = [...details, ...repayments, ...reversals].some((q) => q.isFetching);
  return { loading, combined, results, refetch, retrying };
}
