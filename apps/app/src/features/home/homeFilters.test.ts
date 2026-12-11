import { describe, expect, it } from 'vitest';
import type { Trip } from '@tripmate/core';
import { DEFAULT_STATUS, buildHomeChips, filterHomeTrips } from './homeFilters';

const TODAY = '2026-12-05';
const trip = (id: string, name: string, destination: string, startDate: string, endDate: string, status: 'active' | 'archived' = 'active'): Trip =>
  ({ id, name, destination, startDate, endDate, status }) as unknown as Trip;

const TRIPS = [
  trip('1', 'Coorg Coffee Trail', 'Coorg, Karnataka', '2026-12-04', '2026-12-07'), // ongoing
  trip('2', 'Goa Beach Week', 'adsd', '2026-12-01', '2026-12-08'), // ongoing (a destination that looks like junk must never become a filter)
  trip('3', 'Hampi Weekend', 'as', '2026-12-25', '2026-12-27'), // upcoming
  trip('4', 'Goa Again', 'Goa', '2027-02-01', '2027-02-04'), // upcoming
  trip('5', 'Spiti Loop', 'Spiti Valley', '2026-11-05', '2026-11-10'), // completed
  trip('6', 'Old Trip', 'Coorg', '2025-01-01', '2025-01-02', 'archived'),
];

describe('status filters', () => {
  it('are always exactly All, Completed, Ongoing, Upcoming, in that order, whatever the trips contain', () => {
    expect(buildHomeChips(TRIPS, TODAY).map((c) => c.label)).toEqual(['All', 'Completed', 'Ongoing', 'Upcoming']);
    expect(buildHomeChips([], TODAY).map((c) => c.label)).toEqual(['All', 'Completed', 'Ongoing', 'Upcoming']);
    expect(buildHomeChips(TRIPS, TODAY).map((c) => c.id)).toEqual(['all', 'completed', 'ongoing', 'upcoming']);
  });
  it('never contain destination or search-history text', () => {
    const labels = buildHomeChips(TRIPS, TODAY).map((c) => c.label.toLowerCase());
    expect(labels).not.toContain('adsd');
    expect(labels).not.toContain('as');
  });
  it('All is the default', () => {
    expect(DEFAULT_STATUS).toBe('all');
  });
  it('counts exclude archived trips and follow the typed words', () => {
    expect(buildHomeChips(TRIPS, TODAY).map((c) => c.count)).toEqual([5, 1, 2, 2]);
    expect(buildHomeChips(TRIPS, TODAY, 'goa').map((c) => c.count)).toEqual([2, 0, 1, 1]);
  });
});

describe('filterHomeTrips', () => {
  const ids = (l: Trip[]) => l.map((t) => t.id);
  it('All with nothing typed shows every trip that is not archived', () => {
    expect(ids(filterHomeTrips(TRIPS, '', 'all', TODAY))).toEqual(['1', '2', '3', '4', '5']);
  });
  it('the typed words narrow by trip name; archived trips never appear', () => {
    expect(ids(filterHomeTrips(TRIPS, 'goa', 'all', TODAY))).toEqual(['2', '4']);
    expect(ids(filterHomeTrips(TRIPS, 'old', 'all', TODAY))).toEqual([]);
  });
  it('each status narrows to that status', () => {
    expect(ids(filterHomeTrips(TRIPS, '', 'ongoing', TODAY))).toEqual(['1', '2']);
    expect(ids(filterHomeTrips(TRIPS, '', 'completed', TODAY))).toEqual(['5']);
    expect(ids(filterHomeTrips(TRIPS, '', 'upcoming', TODAY))).toEqual(['3', '4']);
  });
  it('the words and the status combine, and the chip counts equal the results', () => {
    expect(ids(filterHomeTrips(TRIPS, 'goa', 'upcoming', TODAY))).toEqual(['4']);
    expect(ids(filterHomeTrips(TRIPS, 'again', 'ongoing', TODAY))).toEqual([]);
    for (const c of buildHomeChips(TRIPS, TODAY, 'goa')) expect(filterHomeTrips(TRIPS, 'goa', c.id, TODAY).length).toBe(c.count);
  });
});
