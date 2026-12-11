import { useLocalSearchParams } from 'expo-router';
import { TripScope } from '../../../../../features/trips/TripScope';
import { TasksScreen } from '../../../../../features/plan/tasks/TasksScreen';

export default function TasksRoute() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/plan`} backLabel="← Back to plan" title="Travel tasks">
      {(details) => <TasksScreen key={details.trip.id} details={details} />}
    </TripScope>
  );
}
