import { useLocalSearchParams } from 'expo-router';
import { RepaymentForm } from '../../../../../features/trips/RepaymentForm';
import { TripScope } from '../../../../../features/trips/TripScope';

/**
 * Record a payment made outside TripMate. Optional address parameters pre-fill the form from a suggested payment:
 * `to` (the receiver's member id) and `amount` (paise). They only pre-fill; nothing is sent until the person presses Record repayment,
 * and the database checks everything again.
 */
export default function NewRepaymentScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[]; from?: string | string[]; to?: string | string[]; amount?: string | string[] }>();
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const tripId = first(params.tripId) ?? '';
  const amount = Number(first(params.amount));
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/expenses?tab=repayments`} backLabel="← Back to repayments" title="Record a payment">
      {(details) => <RepaymentForm details={details} prefill={{ from: first(params.from), to: first(params.to), amountMinor: Number.isSafeInteger(amount) && amount > 0 ? amount : undefined }} />}
    </TripScope>
  );
}
