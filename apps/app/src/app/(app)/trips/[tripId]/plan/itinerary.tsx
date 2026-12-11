import { useLocalSearchParams } from 'expo-router';
import { ItineraryScreen } from '../../../../../features/plan/itinerary/ItineraryScreen';
import { TripScope } from '../../../../../features/trips/TripScope';

/** Itinerary: day-by-day plan with estimated (planning-only) costs. */
export default function ItineraryRoute() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  return <TripScope tripId={tripId} backHref={`/trips/${tripId}/plan`} backLabel="← Back to plan" title="Itinerary">{(details) => <ItineraryScreen details={details} />}</TripScope>;
}
