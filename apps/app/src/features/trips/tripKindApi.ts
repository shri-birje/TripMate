import { tripKind, type TripDetails, type TripKind } from '@tripmate/core';
import { useTripCollaborated } from './budgetApi';

/**
 * Which kind of trip this is (solo, owner-managed, collaborative), from who is on it plus the database's permanent "ever had two people with
 * accounts" marker. While the marker is still loading the answer is worked out from the members alone; if the marker could NOT be read the
 * trip is treated as collaborative (the safe side: nothing is hidden and no owner shortcut is offered).
 */
export function useTripKind(details: TripDetails): { kind: TripKind; collaborated: boolean; ready: boolean } {
  const marker = useTripCollaborated(details.trip.id);
  const collaborated = marker.data ?? marker.isError;
  return { kind: tripKind(details, collaborated), collaborated, ready: !marker.isPending };
}
