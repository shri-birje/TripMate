import { useLocalSearchParams } from 'expo-router';
import { PollsScreen } from '../../../../../features/plan/polls/PollsScreen';
import { TripScope } from '../../../../../features/trips/TripScope';

/** Group polls for a trip: /trips/[tripId]/plan/polls. */
export default function PollsRoute() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/plan`} backLabel="← Back to plan" title="Group polls">
      {(details) => <PollsScreen details={details} />}
    </TripScope>
  );
}
