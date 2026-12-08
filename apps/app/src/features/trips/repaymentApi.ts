import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { actionItems, type ActionItems, type Repayment, type RepaymentEvent, type RepaymentReversal, type TripDetails } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { repaymentEventsQueryOptions, repaymentMutations, repaymentsQueryOptions, reversalsQueryOptions } from './repaymentQueries';
import type {
  ChangedReversal,
  DecidedRepayment,
  RecordRepaymentVars,
  RecordedRepayment,
  RemindedReversal,
  RepaymentClient,
  RepaymentError,
  RepaymentRef,
  RequestReversalVars,
  RequestedReversal,
  ReverseAttestedVars,
  ReversalRef,
} from './repaymentService';

/**
 * React hooks over the repayment service (M7 Checkpoint 4). All logic lives in repaymentService.ts and repaymentQueries.ts (tested without
 * React); these only attach the signed-in user and the real Supabase client. The single cast is the only place the real client meets the
 * small `RepaymentClient` interface the service is written against. Nothing is fetched until there is a user.
 *
 * Recording a payment or asking for a correction: make ONE id with `newRepaymentId()` / `newReversalId()` when the form opens, keep it in
 * state, and send the same id on every try. A failed write whose `error.outcomeUnknown` is true may have been saved; the lists are re-read
 * automatically and trying again with the same id is safe.
 */
const client = supabase as unknown as RepaymentClient | null;

type Omit3<T> = Omit<T, 'tripId'>;

/** Every repayment of the trip, newest first, in every state. */
export function useRepayments(tripId: string) {
  const userId = useUserId();
  return useQuery<Repayment[], RepaymentError>({ ...repaymentsQueryOptions(client!, userId, tripId), enabled: userId !== null && client !== null });
}

/** Every correction request of the trip, newest first, in every state. */
export function useReversals(tripId: string) {
  const userId = useUserId();
  return useQuery<RepaymentReversal[], RepaymentError>({ ...reversalsQueryOptions(client!, userId, tripId), enabled: userId !== null && client !== null });
}

/** One repayment's history (and its corrections'), oldest first. Nothing here can change an event. */
export function useRepaymentEvents(tripId: string, repaymentId: string, enabled = true) {
  const userId = useUserId();
  return useQuery<RepaymentEvent[], RepaymentError>({ ...repaymentEventsQueryOptions(client!, userId, tripId, repaymentId), enabled: enabled && userId !== null && client !== null });
}

/**
 * What is waiting for the signed-in person on this trip (the "Payments to confirm" list and its badge count). Only items they can
 * decide are counted; the count is a preview of the rules and the database still decides every action.
 */
export function usePaymentsToConfirm(details: TripDetails) {
  const userId = useUserId();
  const tripId = details.trip.id;
  const repayments = useRepayments(tripId);
  const reversals = useReversals(tripId);
  const items = useMemo<ActionItems | null>(
    () => (repayments.data && reversals.data ? actionItems({ details, userId }, repayments.data, reversals.data) : null),
    [details, userId, repayments.data, reversals.data],
  );
  return { items, count: items?.count ?? 0, isPending: repayments.isPending || reversals.isPending, error: repayments.error ?? reversals.error ?? null, repayments, reversals };
}

function useOptions(tripId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMemo(() => repaymentMutations(client!, queryClient, userId, tripId), [queryClient, userId, tripId]);
}

export function useRecordRepayment(tripId: string) {
  return useMutation<RecordedRepayment, RepaymentError, Omit3<RecordRepaymentVars>>(useOptions(tripId).record);
}
export function useConfirmRepayment(tripId: string) {
  return useMutation<DecidedRepayment, RepaymentError, Omit3<RepaymentRef>>(useOptions(tripId).confirm);
}
export function useRejectRepayment(tripId: string) {
  return useMutation<DecidedRepayment, RepaymentError, Omit3<RepaymentRef> & { reason?: string | null }>(useOptions(tripId).reject);
}
export function useCancelRepayment(tripId: string) {
  return useMutation<DecidedRepayment, RepaymentError, Omit3<RepaymentRef>>(useOptions(tripId).cancel);
}
export function useRequestReversal(tripId: string) {
  return useMutation<RequestedReversal, RepaymentError, Omit3<RequestReversalVars>>(useOptions(tripId).requestReversal);
}
export function useRecordAttestedRepayment(tripId: string) {
  return useMutation<RecordedRepayment, RepaymentError, Omit3<RecordRepaymentVars>>(useOptions(tripId).recordAttested);
}
export function useReverseAttestedRepayment(tripId: string) {
  return useMutation<RequestedReversal, RepaymentError, Omit3<ReverseAttestedVars>>(useOptions(tripId).reverseAttested);
}
export function useRespondToReversal(tripId: string) {
  return useMutation<ChangedReversal, RepaymentError, Omit3<ReversalRef> & { decision: 'acknowledge' | 'decline'; note?: string | null }>(useOptions(tripId).respond);
}
export function useWithdrawReversal(tripId: string) {
  return useMutation<ChangedReversal, RepaymentError, Omit3<ReversalRef>>(useOptions(tripId).withdraw);
}
export function useRemindReversal(tripId: string) {
  return useMutation<RemindedReversal, RepaymentError, { reversalId: string }>(useOptions(tripId).remind);
}
export function useProposeOverride(tripId: string) {
  return useMutation<ChangedReversal, RepaymentError, Omit3<ReversalRef> & { reason: string }>(useOptions(tripId).propose);
}
export function useDecideOverride(tripId: string) {
  return useMutation<ChangedReversal, RepaymentError, Omit3<ReversalRef> & { decision: 'approve' | 'refuse'; note?: string | null }>(useOptions(tripId).decide);
}
