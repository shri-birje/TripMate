import { tripPhase, type Trip } from '@tripmate/core';
import { searchTripsByName } from '../trips/tripSearch';

/**
 * The status filter under the open search on Home (phone): always the same four choices in the same order (All, Completed, Ongoing, Upcoming),
 * All selected by default. Each shows how many trips would match the words typed so far. Nothing is built from trip names, destinations or earlier
 * searches. Archived trips are never listed (they have their own screen).
 */
export type StatusFilter = 'all' | 'completed' | 'ongoing' | 'upcoming';
export type HomeChip = { id: StatusFilter; label: string; count: number };

export const DEFAULT_STATUS: StatusFilter = 'all';

const STATUSES: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'completed', label: 'Completed' },
  { id: 'ongoing', label: 'Ongoing' },
  { id: 'upcoming', label: 'Upcoming' },
];

/** Not archived, and matching the typed words (trip name, the same rule as the Search screen). */
function matching(trips: readonly Trip[], query: string): Trip[] {
  const live = trips.filter((t) => t.status !== 'archived');
  if (query.trim() === '') return live;
  const hit = new Set(searchTripsByName(live, query).map((t) => t.id));
  return live.filter((t) => hit.has(t.id));
}

export function buildHomeChips(trips: readonly Trip[], today: string, query = ''): HomeChip[] {
  const list = matching(trips, query);
  return STATUSES.map((s) => ({ id: s.id, label: s.label, count: s.id === 'all' ? list.length : list.filter((t) => tripPhase(t.startDate, t.endDate, today) === s.id).length }));
}

/** The trips for Home's open search: the typed words AND the selected status. */
export function filterHomeTrips(trips: readonly Trip[], query: string, status: StatusFilter, today: string): Trip[] {
  const list = matching(trips, query);
  return status === 'all' ? list : list.filter((t) => tripPhase(t.startDate, t.endDate, today) === status);
}
