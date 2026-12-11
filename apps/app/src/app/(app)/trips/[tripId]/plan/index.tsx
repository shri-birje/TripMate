import { useLocalSearchParams } from 'expo-router';
import { PlanHub } from '../../../../../features/plan/hub/PlanHub';
import { TripScope } from '../../../../../features/trips/TripScope';

/** Plan hub: the four planning areas of a trip with their progress. */
export default function PlanScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  return <TripScope tripId={tripId} backHref={`/trips/${tripId}`} backLabel="← Back to trip" title="Plan">{(details) => <PlanHub details={details} />}</TripScope>;
}
