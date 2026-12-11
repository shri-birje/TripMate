import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlaceSearcher, mergeSuggestions, parseRemote, type FetchLike } from './placesApi';
import { searchLocal } from './localPlaces';

/** What a real person types, against the real bundled dataset: these are the cases that failed on a physical phone (Karnataka found nothing; Goa found Genoa, Italy). */
const first = (q: string) => searchLocal(q)[0];

describe('offline destination data', () => {
  it.each([
    ['Goa', 'Goa', 'State/UT · India'],
    ['Karnataka', 'Karnataka', 'State/UT · India'],
    ['Kerala', 'Kerala', 'State/UT · India'],
    ['Maharashtra', 'Maharashtra', 'State/UT · India'],
    ['Tamil Nadu', 'Tamil Nadu', 'State/UT · India'],
    ['Delhi', 'Delhi', 'State/UT · India'],
    ['Switzerland', 'Switzerland', 'Country'],
  ])('%s is the first suggestion', (q, name, secondary) => {
    const r = first(q)!;
    expect(r.name).toBe(name);
    expect(r.secondary).toBe(secondary);
  });

  it.each([
    ['Bengaluru', 'Bengaluru', 'Karnataka, India'],
    ['Bangalore', 'Bengaluru', 'Karnataka, India'],
    ['Bombay', 'Mumbai', 'Maharashtra, India'],
    ['Belagavi', 'Belagavi', 'Karnataka, India'],
    ['Belgaum', 'Belagavi', 'Karnataka, India'],
    ['Mumbai', 'Mumbai', 'Maharashtra, India'],
    ['Manali', 'Manali', 'Himachal Pradesh, India'],
    ['London', 'London', 'England, United Kingdom'],
    ['Paris', 'Paris', 'Île-de-France, France'],
    ['Dubai', 'Dubai', 'Dubai, United Arab Emirates'],
    ['Tokyo', 'Tokyo', 'Japan'],
  ])('%s finds %s', (q, name, secondary) => {
    const r = first(q)!;
    expect(r.name).toBe(name);
    // the region line is checked loosely for places whose first-level name varies in the source data
    expect(r.secondary.endsWith(secondary.split(', ').pop()!)).toBe(true);
  });

  it('never invents precision: every suggestion is a place name with at most area and country', () => {
    for (const q of ['goa', 'kar', 'mum', 'par']) for (const r of searchLocal(q)) expect(r.address.split(', ').length).toBeLessThanOrEqual(3);
  });
  it('accent and case insensitive', () => {
    expect(first('ZURICH')!.name).toBe('Zurich');
    expect(first('zürich')!.name).toBe('Zurich');
  });
});

describe('merging with the live service', () => {
  const remoteJson = (rows: object[]) => ({ results: rows });
  const genoa = { id: 3176959, name: 'Genoa', latitude: 44.41, longitude: 8.93, country: 'Italy', country_code: 'IT', admin1: 'Liguria', population: 580000 };

  it('drops the live service\'s loose match (Goa -> Genoa) and keeps Goa first', () => {
    const merged = mergeSuggestions('Goa', searchLocal('Goa'), parseRemote(remoteJson([genoa])));
    expect(merged.map((m) => m.name)).not.toContain('Genoa');
    expect(merged[0]!.name).toBe('Goa');
  });
  it('removes a live duplicate of an offline place', () => {
    const dup = { id: 1277333, name: 'Bengaluru', latitude: 12.97, longitude: 77.59, country: 'India', country_code: 'IN', admin1: 'Karnataka', population: 8400000 };
    const merged = mergeSuggestions('Bengaluru', searchLocal('Bengaluru'), parseRemote(remoteJson([dup])));
    expect(merged.filter((m) => m.name === 'Bengaluru')).toHaveLength(1);
  });
  it('adds a town the offline data does not have, with its area', () => {
    const town = { id: 1, name: 'Gokak', latitude: 16.17, longitude: 74.82, country: 'India', country_code: 'IN', admin1: 'Karnataka', population: 60000 };
    const merged = mergeSuggestions('Gokak', searchLocal('Gokak'), parseRemote(remoteJson([town])));
    expect(merged[0]!.name).toBe('Gokak');
    expect(merged[0]!.secondary).toContain('Karnataka');
  });
  it('lifts India without hiding other countries: an exact Paris in France is still offered', () => {
    const names = searchLocal('Paris').map((r) => `${r.name}|${r.cc}`);
    expect(names).toContain('Paris|FR');
  });
  it('keeps a one-typo live match for a longer query', () => {
    const town = { id: 2, name: 'Belagavi', latitude: 15.85, longitude: 74.5, country: 'India', country_code: 'IN', admin1: 'Karnataka', population: 490000 };
    const merged = mergeSuggestions('Belagavo', [], parseRemote(remoteJson([town])));
    expect(merged.map((m) => m.name)).toEqual(['Belagavi']);
  });
});

describe('searcher: outages and limits', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the offline answers when the live service is down, and pauses it', async () => {
    let now = 0;
    const f = vi.fn<FetchLike>(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    const s = createPlaceSearcher({ fetch: f, now: () => now, debounceMs: 10 });
    const a = s.search('Goa');
    await vi.advanceTimersByTimeAsync(20);
    expect((await a)![0]!.name).toBe('Goa');
    expect(f).toHaveBeenCalledTimes(1);
    const b = s.search('Kerala'); // the live half is paused after a 429: no second request
    await vi.advanceTimersByTimeAsync(20);
    expect((await b)![0]!.name).toBe('Kerala');
    expect(f).toHaveBeenCalledTimes(1);
    now += 61_000; // the pause is over
    const c = s.search('Karnataka');
    await vi.advanceTimersByTimeAsync(20);
    await c;
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('a timeout still answers from the offline data', async () => {
    const hang = ((_u: string, init?: { signal?: AbortSignal }) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as FetchLike;
    const s = createPlaceSearcher({ fetch: hang, debounceMs: 10, timeoutMs: 50 });
    const p = s.search('Maharashtra');
    await vi.advanceTimersByTimeAsync(100);
    expect((await p)![0]!.name).toBe('Maharashtra');
  });
});
