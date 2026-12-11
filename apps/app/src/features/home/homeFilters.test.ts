import { describe, expect, it } from 'vitest';
import type { Trip } from '@tripmate/core';
import { MAX_PLACE_CHIPS, buildHomeChips, filterHomeTrips, placeKey } from './homeFilters';

const TODAY = '2026-12-05';
const trip = (id: string, name: string, destination: string, startDate: string, endDate: string, status: 'active' | 'archived' = 'active'): Trip =>
  ({ id, name, destination, startDate, endDate, status }) as unknown as Trip;

const TRIPS = [
  trip('1', 'Coorg Coffee Trail', 'Coorg, Karnataka', '2026-12-04', '2026-12-07'), // ongoing
  trip('2', 'Goa Beach Week', 'Goa', '2026-12-01', '2026-12-08'), // ongoing
  trip('3', 'Hampi Weekend', 'Hampi', '2026-12-25', '2026-12-27'), // upcoming
  trip('4', 'Goa Again', 'goa, India', '2027-02-01', '2027-02-04'), // upcoming, same place as 2 (case and region differ)
  trip('5', 'Spiti Loop', 'Spiti Valley', '2026-11-05', '2026-11-10'), // completed
  trip('6', 'Old Trip', 'Coorg', '2025-01-01', '2025-01-02', 'archived'),
];

describe('placeKey', () => {
  it('is the part before the first comma, folded', () => {
    expect(placeKey('Coorg, Karnataka')).toBe('coorg');
    expect(placeKey('  Goa ')).toBe('goa');
    expect(placeKey('Zürich, Switzerland')).toBe('zurich');
    expect(placeKey('')).toBe('');
  });
});

describe('buildHomeChips (from the real trips)', () => {
  const chips = buildHomeChips(TRIPS, TODAY);
  it('offers a status chip only for statuses that have trips, with counts', () => {
    expect(chips.filter((c) => c.kind === 'phase').map((c) => [c.label, c.count])).toEqual([['Ongoing', 2], ['Upcoming', 2], ['Completed', 1]]);
    expect(buildHomeChips([TRIPS[2]!], TODAY).filter((c) => c.kind === 'phase').map((c) => c.label)).toEqual(['Upcoming']);
  });
  it('groups places case-insensitively by main place, most common first, never archived trips', () => {
    const places = chips.filter((c) => c.kind === 'place');
    expect(places[0]).toMatchObject({ id: 'place:goa', label: 'Goa', count: 2 });
    expect(places.map((c) => c.label)).not.toContain('Old Trip');
    // the archived Coorg trip does not add to Coorg's count
    expect(places.find((c) => c.id === 'place:coorg')?.count).toBe(1);
  });
  it('limits the place chips', () => {
    const many = Array.from({ length: 12 }, (_, i) => trip(`m${i}`, `T${i}`, `Place ${i}`, '2026-12-25', '2026-12-26'));
    expect(buildHomeChips(many, TODAY).filter((c) => c.kind === 'place')).toHaveLength(MAX_PLACE_CHIPS);
  });
  it('has no chips when there are no trips', () => {
    expect(buildHomeChips([], TODAY)).toEqual([]);
    expect(buildHomeChips([TRIPS[5]!], TODAY)).toEqual([]);
  });
});

describe('filterHomeTrips (live as the person types)', () => {
  const ids = (l: Trip[]) => l.map((t) => t.id);
  it('with nothing typed and no chip, shows every trip that is not archived', () => {
    expect(ids(filterHomeTrips(TRIPS, '', null, TODAY))).toEqual(['1', '2', '3', '4', '5']);
  });
  it('narrows by the typed words in the trip name', () => {
    expect(ids(filterHomeTrips(TRIPS, 'goa', null, TODAY))).toEqual(['2', '4']);
    expect(ids(filterHomeTrips(TRIPS, 'COFFEE trail', null, TODAY))).toEqual(['1']);
    expect(ids(filterHomeTrips(TRIPS, 'zzz', null, TODAY))).toEqual([]);
  });
  it('never returns an archived trip, even when its name matches', () => {
    expect(ids(filterHomeTrips(TRIPS, 'old', null, TODAY))).toEqual([]);
  });
  it('a status chip narrows to that status', () => {
    expect(ids(filterHomeTrips(TRIPS, '', 'phase:ongoing', TODAY))).toEqual(['1', '2']);
    expect(ids(filterHomeTrips(TRIPS, '', 'phase:completed', TODAY))).toEqual(['5']);
  });
  it('a place chip narrows to that place', () => {
    expect(ids(filterHomeTrips(TRIPS, '', 'place:goa', TODAY))).toEqual(['2', '4']);
  });
  it('a chip and typed words combine', () => {
    expect(ids(filterHomeTrips(TRIPS, 'again', 'place:goa', TODAY))).toEqual(['4']);
    expect(ids(filterHomeTrips(TRIPS, 'again', 'phase:ongoing', TODAY))).toEqual([]);
  });
});
