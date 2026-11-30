import { useLocalSearchParams } from 'expo-router';
import { parseRepaymentFilter } from '@tripmate/core';
import { RepaymentDetail } from '../../../../../features/trips/RepaymentDetail';
import { TripScope } from '../../../../../features/trips/TripScope';

/**
 * One payment recorded on the trip: its status, who did what, the actions you may take, any correction and its history.
 * Who may open it is decided by the database (only active members of the trip can read repayments).
 */
export default function RepaymentScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[]; repaymentId?: string | string[]; status?: string | string[] }>();
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const tripId = first(params.tripId);
  const repaymentId = first(params.repaymentId);
  const status = parseRepaymentFilter(first(params.status));
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/expenses?tab=repayments&status=${status}`} backLabel="← Back to repayments" title="Payment">
      {(details) => <RepaymentDetail details={details} repaymentId={repaymentId} returnFilter={status} />}
    </TripScope>
  );
}
