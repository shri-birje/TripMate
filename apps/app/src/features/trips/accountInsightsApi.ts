import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { accountInsights, coverage, type AccountInsights, type AccountInsightsOptions, type AccountTripInput, type Coverage, type Trip } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { expensesQueryOptions, retryRead } from './expenseQueries';
import type { ExpenseClient } from './expenseService';
import { useExpenseCategories } from './expenseApi';
import { tripDetailsKey } from './tripDetailsApi';
import { getTripDetails, type TripDetailsClient } from './tripDetailsService';
import { useTrips } from './tripApi';

const expenseClient = supabase as unknown as ExpenseClient | null;
const detailsClient = supabase as unknown as TripDetailsClient | null;

export interface AccountInsightsState {
  /** Every accessible trip, for the trip chooser. */
  allTrips: Trip[];
  /** The trips in scope (the person's accessible trips, archived ones included, or just the selected one). */
  trips: Trip[];
  /** Still reading something for the first time. */
  loading: boolean;
  /** Only meaningful when `coverage.complete`: a partial amount is never presented as the total. */
  result: AccountInsights | null;
  coverage: Coverage;
  /** The trip list or the categories could not be read, so nothing can be shown. */
  unavailable: boolean;
  retry: () => void;
  retrying: boolean;
}

/**
 * Account-wide Insights data: for every accessible trip (archived ones included), the person's own member id and the trip's expenses, using the
 * SAME cached queries the trip screens and Home use, so opening Insights after Home costs no extra reads for trips already loaded.
 *
 * Request count (worst case, nothing cached): 1 trips list + 1 categories + per trip: people (a few small reads) + expenses (3 paged reads of up to
 * 1000 rows). With a trip selected, only that trip is read. Nothing is fetched until the screen opens.
 *
 * If ANY trip could not be read, `coverage.complete` is false and `result` is null: the screen shows "could not load" with a retry, never a smaller
 * total as if it were the real one.
 */
export function useAccountInsights(options: AccountInsightsOptions): AccountInsightsState {
  const userId = useUserId();
  const tripsQuery = useTrips();
  const categories = useExpenseCategories();
  const all = tripsQuery.data;
  const scope = useMemo(() => (all ? all.filter((t) => options.tripId === null || t.id === options.tripId) : []), [all, options.tripId]);
  const enabled = userId !== null && expenseClient !== null && detailsClient !== null && all !== undefined;

  const details = useQueries({
    queries: scope.map((t) => ({ queryKey: tripDetailsKey(userId, t.id), queryFn: () => getTripDetails(detailsClient!, t.id), enabled, staleTime: 15_000, retry: 1 })),
  });
  const expenses = useQueries({
    queries: scope.map((t) => ({ ...expensesQueryOptions(expenseClient!, userId, t.id), enabled, retry: retryRead })),
  });

  const inputs = useMemo(() => {
    const ok: AccountTripInput[] = [];
    const results = scope.map((t, i) => {
      const d = details[i]?.data;
      const e = expenses[i]?.data;
      const me = d?.members.find((m) => m.userId !== null && m.userId === userId);
      if (!d || !e || !me) return { tripId: t.id, ok: false };
      ok.push({ tripId: t.id, tripName: t.name, currency: t.currency, memberId: me.id, expenses: e });
      return { tripId: t.id, ok: true };
    });
    return { ok, results };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, userId, details.map((q) => q.dataUpdatedAt).join(','), expenses.map((q) => q.dataUpdatedAt).join(',')]);

  const cov = useMemo(() => coverage(inputs.results), [inputs.results]);
  const result = useMemo(() => (cov.complete && categories.data ? accountInsights(inputs.ok, categories.data, options) : null), [cov.complete, categories.data, inputs.ok, options]);

  const parts = [...details, ...expenses];
  const loading = tripsQuery.isPending || categories.isPending || parts.some((q) => q.isPending && !q.isError);
  const unavailable = (tripsQuery.isError && !all) || (categories.isError && !categories.data);
  const retry = () => {
    if (tripsQuery.isError || !all) void tripsQuery.refetch();
    if (categories.isError || !categories.data) void categories.refetch();
    for (const q of parts) if (q.isError || q.data === undefined) void q.refetch();
  };
  return { allTrips: all ?? [], trips: scope, loading, result, coverage: cov, unavailable, retry, retrying: tripsQuery.isFetching || categories.isFetching || parts.some((q) => q.isFetching) };
}
