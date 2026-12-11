import { useLocalSearchParams } from 'expo-router';
import { TripScope } from '../../../../../features/trips/TripScope';
import { PackingScreen } from '../../../../../features/plan/packing/PackingScreen';

export default function PackingRoute() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/plan`} backLabel="← Back to plan" title="Things to take">
      {(details) => <PackingScreen key={details.trip.id} details={details} />}
    </TripScope>
  );
}
