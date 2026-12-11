import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_MAX, RESULT_LIMIT, buildAddress, createPlaceSearcher, nextActiveIndex, parseGeocoderResponse, geocoderUrl, type FetchLike } from './placesApi';

import { GEOCODER_URL } from './placesApi';

/** A result shaped like a real Open-Meteo geocoding reply (captured 2026-12-10 for "Goa" / "Bengaluru"; ids and fields as returned). */
const place = (o: Record<string, unknown>) => ({ id: 1, elevation: 10, feature_code: 'PPL', country_code: 'IN', timezone: 'Asia/Kolkata', ...o });

describe('parseGeocoderResponse', () => {
  it('parses real-shaped results', () => {
    const r = parseGeocoderResponse({
      results: [
        place({ id: 1712808, name: 'Goa', latitude: 13.6978, longitude: 74.0, country: 'India', admin1: 'Karnataka', admin2: 'Udupi' }),
        place({ id: 1277333, name: 'Bengaluru', latitude: 12.97194, longitude: 77.59369, country: 'India', admin1: 'Karnataka', admin2: 'Bengaluru Urban' }),
        place({ id: 2643743, name: 'London', latitude: 51.50853, longitude: -0.12574, country: 'United Kingdom', admin1: 'England', admin2: 'Greater London' }),
      ],
      generationtime_ms: 0.14,
    });
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ id: 'geonames1712808', name: 'Goa', secondary: 'Udupi, Karnataka, India', address: 'Goa, Udupi, Karnataka, India', lat: 13.6978, lng: 74 });
    expect(r[2]).toMatchObject({ name: 'London', secondary: 'Greater London, England, United Kingdom', lat: 51.50853, lng: -0.12574 });
  });
  it('a reply with no matches (the API omits "results") is an empty list, not an error', () => {
    expect(parseGeocoderResponse({ generationtime_ms: 0.2 })).toEqual([]);
  });
  it('skips results with missing or bad coordinates or no name, and survives junk', () => {
    expect(parseGeocoderResponse(null)).toEqual([]);
    expect(parseGeocoderResponse({ results: 'x' })).toEqual([]);
    const r = parseGeocoderResponse({
      results: [
        place({ name: 'A' }),
        place({ name: 'B', latitude: '1', longitude: '2' }),
        place({ name: 'C', latitude: 10, longitude: 200 }),
        place({ name: 'D', latitude: 95, longitude: 10 }),
        place({ latitude: 1, longitude: 1 }),
        null,
        place({ name: 'Ok', latitude: 2, longitude: 1 }),
      ],
    });
    expect(r.map((x) => x.name)).toEqual(['Ok']);
  });
  it('drops duplicates', () => {
    const g = place({ name: 'Goa', latitude: 1, longitude: 2, country: 'India' });
    expect(parseGeocoderResponse({ results: [g, g, place({ name: 'Pune', latitude: 3, longitude: 4, country: 'India' })] }).map((x) => x.name)).toEqual(['Goa', 'Pune']);
  });
});

describe('buildAddress', () => {
  it('joins parts once, without repeats, capped at 300', () => {
    expect(buildAddress({ name: 'Paris', admin1: 'Paris', country: 'France' })).toBe('Paris, France');
    expect(buildAddress({})).toBe('');
    expect(buildAddress({ name: 'x'.repeat(400) })).toHaveLength(300);
  });
});

describe('geocoderUrl', () => {
  it('only carries the typed text, count, language and format', () => {
    expect(geocoderUrl(' Goa & co ')).toBe(`${GEOCODER_URL}?name=Goa%20%26%20co&count=10&language=en&format=json`);
  });
});

describe('nextActiveIndex', () => {
  it('wraps with the arrow keys and ignores other keys', () => {
    expect(nextActiveIndex('ArrowDown', -1, 3)).toBe(0);
    expect(nextActiveIndex('ArrowDown', 2, 3)).toBe(0);
    expect(nextActiveIndex('ArrowUp', -1, 3)).toBe(2);
    expect(nextActiveIndex('ArrowUp', 0, 3)).toBe(2);
    expect(nextActiveIndex('ArrowUp', 2, 3)).toBe(1);
    expect(nextActiveIndex('a', 0, 3)).toBeNull();
    expect(nextActiveIndex('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('createPlaceSearcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const ok = (names: string[]) => ({ ok: true, status: 200, json: async () => ({ results: names.map((n, i) => place({ id: i + 1, name: n, latitude: 1, longitude: 2 })) }) });

  it('does not search under 3 characters and does not call the network', async () => {
    const f = vi.fn<FetchLike>();
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    expect(await s.search('go')).toBeNull();
    expect(await s.search('  g ')).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f).not.toHaveBeenCalled();
  });

  it('debounces: only the last of quick keystrokes is requested', async () => {
    const f = vi.fn<FetchLike>(async () => ok(['Goa Velha']));
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    const a = s.search('goa');
    await vi.advanceTimersByTimeAsync(200);
    const b = s.search('goa v');
    await vi.advanceTimersByTimeAsync(349);
    expect(f).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toContain('name=goa%20v');
    expect(await a).toBeNull();
    expect((await b)!.map((x) => x.name)).toEqual(['Goa Velha']);
  });

  it('aborts the previous in-flight request and ignores its answer', async () => {
    const signals: AbortSignal[] = [];
    const f: FetchLike = (_u, init) => {
      signals.push(init!.signal!);
      return new Promise((_res, rej) => init!.signal!.addEventListener('abort', () => rej(new Error('aborted'))));
    };
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    const a = s.search('paris');
    await vi.advanceTimersByTimeAsync(400);
    expect(signals).toHaveLength(1);
    const b = s.search('parisx');
    expect(signals[0]!.aborted).toBe(true);
    expect(await a).toBeNull();
    s.cancel();
    expect(await b).toBeNull();
  });

  it('caches per query for the session (case and spacing insensitive)', async () => {
    const f = vi.fn<FetchLike>(async () => ok(['Rome']));
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    const first = s.search('rome');
    await vi.advanceTimersByTimeAsync(400);
    await first;
    expect((await s.search(' ROME '))!.map((x) => x.name)).toEqual(['Rome']);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('rejects on a failed or non-OK reply and does not cache it', async () => {
    const f = vi.fn<FetchLike>(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    let now = 0;
    const s = createPlaceSearcher({ fetch: f, local: () => [], now: () => now });
    const p = s.search('berlin');
    const caught = p.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(400);
    expect(await caught).toMatch(/503/);
    now += 61_000; // the live half rests after a server error; once the pause is over it is asked again
    const p2 = s.search('berlin').catch(() => 'again');
    await vi.advanceTimersByTimeAsync(400);
    await p2;
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a stale reply that ignores the abort signal can never replace a newer search', async () => {
    const resolvers: ((v: ReturnType<typeof ok>) => void)[] = [];
    const f: FetchLike = () => new Promise((res) => resolvers.push(res));
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    const a = s.search('paris');
    await vi.advanceTimersByTimeAsync(400);
    const b = s.search('parma');
    await vi.advanceTimersByTimeAsync(400);
    expect(resolvers).toHaveLength(2);
    resolvers[1]!(ok(['Parma']));
    resolvers[0]!(ok(['Paris'])); // the old one answers last
    expect((await b)!.map((x) => x.name)).toEqual(['Parma']);
    expect(await a).toBeNull();
  });

  it('bounds the results and the cache', async () => {
    const f = vi.fn<FetchLike>(async () => ok(Array.from({ length: 12 }, (_, i) => 'Place' + i)));
    const s = createPlaceSearcher({ fetch: f, local: () => [] });
    const p = s.search('place');
    await vi.advanceTimersByTimeAsync(400);
    expect((await p)!.length).toBeLessThanOrEqual(RESULT_LIMIT);
    for (let i = 0; i < CACHE_MAX + 5; i++) {
      const q = s.search('query' + i);
      await vi.advanceTimersByTimeAsync(400);
      await q;
    }
    const calls = f.mock.calls.length;
    const again = s.search('place'); // the oldest entry was evicted: it is requested again
    await vi.advanceTimersByTimeAsync(400);
    await again;
    expect(f.mock.calls.length).toBe(calls + 1);
  });
  it('a geocoder that never answers is abandoned after the timeout and reported as a failure, not left loading', async () => {
    const s = createPlaceSearcher({ local: () => [], fetch: ((_u: string, init?: { signal?: AbortSignal }) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as FetchLike, debounceMs: 10, timeoutMs: 50 });
    const p = s.search('Goa');
    const done = expect(p).rejects.toThrow('geocoder timeout');
    await vi.advanceTimersByTimeAsync(100);
    await done;
  });
});
