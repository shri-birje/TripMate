import { tripPhase, type Trip } from '@tripmate/core';
import { searchTripsByName } from '../trips/tripSearch';

/**
 * Quick-filter chips for the expandable search on Home (phone). They are built from the trips the person actually has: a status chip only when
 * at least one trip has that status, and the places they travel to most. Nothing is invented. One chip can be active at a time; it narrows the
 * trips (and combines with the words typed in the search box).
 */
export type HomeChip = { id: string; kind: 'phase' | 'place'; label: string; count: number };

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** The main place of a destination: the part before the first comma ("Coorg, Karnataka" -> "Coorg"). */
export function placeKey(destination: string): string {
  return fold(destination.split(',')[0] ?? '');
}
const placeLabel = (destination: string) => (destination.split(',')[0] ?? '').trim();

const PHASES: { id: 'ongoing' | 'upcoming' | 'completed'; label: string }[] = [
  { id: 'ongoing', label: 'Ongoing' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' },
];

export const MAX_PLACE_CHIPS = 4;

/** Archived trips are not on Home, so they never produce a chip. */
export function buildHomeChips(trips: readonly Trip[], today: string): HomeChip[] {
  const live = trips.filter((t) => t.status !== 'archived');
  const chips: HomeChip[] = [];
  for (const p of PHASES) {
    const count = live.filter((t) => tripPhase(t.startDate, t.endDate, today) === p.id).length;
    if (count > 0) chips.push({ id: `phase:${p.id}`, kind: 'phase', label: p.label, count });
  }
  const places = new Map<string, { label: string; count: number }>();
  for (const t of live) {
    const key = placeKey(t.destination);
    if (!key) continue;
    const entry = places.get(key);
    if (entry) entry.count += 1;
    else places.set(key, { label: placeLabel(t.destination), count: 1 });
  }
  [...places.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
    .slice(0, MAX_PLACE_CHIPS)
    .forEach(([key, v]) => chips.push({ id: `place:${key}`, kind: 'place', label: v.label, count: v.count }));
  return chips;
}

/** Trips for Home: not archived, narrowed by the typed words (trip name, same rule as the Search screen) and by the active chip. */
export function filterHomeTrips(trips: readonly Trip[], query: string, chipId: string | null, today: string): Trip[] {
  let list = trips.filter((t) => t.status !== 'archived');
  if (query.trim() !== '') {
    const matched = new Set(searchTripsByName(list, query).map((t) => t.id));
    list = list.filter((t) => matched.has(t.id));
  }
  if (chipId) {
    if (chipId.startsWith('phase:')) {
      const phase = chipId.slice('phase:'.length);
      list = list.filter((t) => tripPhase(t.startDate, t.endDate, today) === phase);
    } else if (chipId.startsWith('place:')) {
      const key = chipId.slice('place:'.length);
      list = list.filter((t) => placeKey(t.destination) === key);
    }
  }
  return list;
}
