import { countryName, matchStrength, normalise, rank, searchLocal, type Ranked } from './localPlaces';

/**
 * Destination suggestions, in two halves. (1) An offline dataset (localPlaces.ts, GeoNames CC BY 4.0) answers instantly and is what finds states, countries,
 * regions and well-known destinations. (2) The free Open-Meteo geocoding API adds the long tail of towns. Results are merged: exact matches first, India lifted a
 * little (never hidden), duplicates removed, and a live answer that only loosely resembles the text (the API's fuzzy match turns "Goa" into "Genoa") is dropped.
 * If the live service is slow, rate-limited or down, the offline answers are still shown. About the live half: the free Open-Meteo geocoding API (https://open-meteo.com/en/docs/geocoding-api; GeoNames data, no API key,
 * browser-callable with open CORS, free for non-commercial use, fair-use limits). It matches CITIES, towns, regions and countries, which is what a
 * trip destination is; it does not return street addresses or venues.
 *
 * Why not Photon (photon.komoot.io): the public demo server accepts the connection and then never answers (observed 2026-12-10: five
 * of five requests, every place, timed out with no HTTP response), so every search ended in "Suggestions are unavailable". Nominatim is not allowed for
 * as-you-type search by its usage policy.
 *
 * Fair use: nothing is sent before 3 characters, typing is debounced, the previous request is aborted, results are cached per query for the
 * session, and a request that does not answer within REQUEST_TIMEOUT_MS is abandoned. ONLY the typed text goes to the geocoder: no user id, trip
 * data, email or device details. To change provider, change GEOCODER_URL / the parser here, nothing else.
 */
export const GEOCODER_URL = 'https://geocoding-api.open-meteo.com/v1/search';
export const REQUEST_TIMEOUT_MS = 8000;
export const MIN_QUERY_LENGTH = 3;
export const DEBOUNCE_MS = 350;
export const RESULT_LIMIT = 6;
/** The live API is asked for more than is shown, because the loose matches are filtered out afterwards. */
export const REMOTE_COUNT = 10;
/** After a failure or a rate limit the live half is left alone for this long (the offline answers carry on). */
export const REMOTE_PAUSE_MS = 60_000;
export const ADDRESS_MAX = 300;
/** At most this many distinct queries are kept in the in-memory cache (oldest dropped first). Nothing is ever written to storage. */
export const CACHE_MAX = 50;

export interface PlaceSuggestion {
  id: string;
  /** Clean primary line: the place name. This becomes the trip's destination text. */
  name: string;
  /** Secondary line: region, country. */
  secondary: string;
  /** One readable line: name, street, city, state, country. */
  address: string;
  lat: number;
  lng: number;
}

type Props = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Joins the non-empty parts, dropping repeats (case-insensitive), so "Paris, Paris, France" becomes "Paris, France". */
function joinUnique(parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.join(', ');
}

/** A readable single line: name, then the larger areas it sits in (each once), capped at ADDRESS_MAX. */
export function buildAddress(p: Props): string {
  return joinUnique([str(p.name), str(p.admin3), str(p.admin2), str(p.admin1), str(p.country)]).slice(0, ADDRESS_MAX);
}

/** The second line under a suggestion: the region and country the place is in. */
export function buildSecondary(p: Props, name: string): string {
  return joinUnique([str(p.admin2), str(p.admin1), str(p.country)].filter((x) => x.toLowerCase() !== name.toLowerCase()));
}

export interface RemotePlace extends PlaceSuggestion {
  cc: string;
  population: number;
  admin1: string;
}

/** Turns an Open-Meteo geocoding reply into suggestions. Anything malformed (no coordinates, no name) is skipped, never thrown. */
export function parseGeocoderResponse(json: unknown): PlaceSuggestion[] {
  return parseRemote(json).map(({ cc: _cc, population: _p, admin1: _a, ...s }) => s);
}

export function parseRemote(json: unknown): RemotePlace[] {
  const results = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: RemotePlace[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const props = r as Props | null;
    if (!props || typeof props !== 'object') continue;
    const { latitude: lat, longitude: lng } = props;
    if (typeof lng !== 'number' || typeof lat !== 'number') continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const name = str(props.name).slice(0, 100);
    if (!name) continue;
    const address = buildAddress(props) || name;
    const key = `${name.toLowerCase()}|${address.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = typeof props.id === 'number' ? `geonames${props.id}` : key;
    out.push({ id, name, secondary: buildSecondary(props, name), address, lat, lng, cc: str(props.country_code).toUpperCase(), population: typeof props.population === 'number' ? props.population : 0, admin1: str(props.admin1) });
  }
  return out;
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface PlacesClientOptions {
  fetch?: FetchLike;
  baseUrl?: string;
  debounceMs?: number;
  timeoutMs?: number;
  /** The offline half; tests may replace it. */
  local?: (text: string) => Ranked[];
  now?: () => number;
}

const cacheKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function canSearch(text: string): boolean {
  return text.trim().length >= MIN_QUERY_LENGTH;
}

export function geocoderUrl(text: string, baseUrl = GEOCODER_URL): string {
  return `${baseUrl}?name=${encodeURIComponent(text.trim())}&count=${REMOTE_COUNT}&language=en&format=json`;
}

/** True when two spellings differ by at most one letter (a typo), for queries long enough that this is not a coincidence. */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return a === b;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * Combines the offline and live answers into one list, best first. A live result is kept only if its name really matches what was typed (the start of
 * a word, the whole name, or one typo away for longer queries), is dropped when the offline data already has the same place (same name, within about
 * 80 km), and is ranked by the same rules as the offline ones.
 */
export function mergeSuggestions(text: string, local: Ranked[], remote: RemotePlace[], limit = RESULT_LIMIT): PlaceSuggestion[] {
  const q = normalise(text);
  const all: (PlaceSuggestion & { rank: number })[] = local.map((l) => ({ ...l }));
  const seen = new Set<string>();
  for (const r of remote) {
    const n = normalise(r.name);
    let strength = matchStrength(q, n);
    if (strength === 0 && q.length >= 5 && withinOneEdit(q, n)) strength = 400;
    if (strength === 0) continue;
    if (local.some((l) => normalise(l.name) === n && Math.abs(l.lat - r.lat) < 0.7 && Math.abs(l.lng - r.lng) < 0.7)) continue;
    const key = `${n}|${normalise(r.admin1)}|${r.cc}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { cc, population, admin1: _a, ...s } = r;
    all.push({ ...s, secondary: s.secondary || countryName(cc), rank: rank(strength, 'city', population, cc) });
  }
  return all.sort((a, b) => b.rank - a.rank).slice(0, limit).map(({ rank: _r, ...s }) => s as PlaceSuggestion);
}

export interface PlaceSearcher {
  /**
   * Debounced search. Resolves with suggestions, or null when this call was superseded by a newer one / cancelled / too short
   * (the caller should simply ignore null). Rejects when the service fails. Cached queries answer at once, without a request.
   */
  search(text: string): Promise<PlaceSuggestion[] | null>;
  cancel(): void;
}

export function createPlaceSearcher(opts: PlacesClientOptions = {}): PlaceSearcher {
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const wait = opts.debounceMs ?? DEBOUNCE_MS;
  const localSearch = opts.local ?? ((t: string) => searchLocal(t));
  const clock = opts.now ?? Date.now;
  const cache = new Map<string, PlaceSuggestion[]>();
  // Every search and every cancel moves this forward; an answer is used only if it still belongs to the latest one, so a slow, stale reply can never replace a newer search.
  let token = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let abort: AbortController | null = null;
  let supersede: (() => void) | null = null;
  // After a failure or a rate limit the live half is skipped for a while; the offline answers still appear.
  let remoteBlockedUntil = 0;

  const cancel = () => {
    token += 1;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    abort?.abort();
    abort = null;
    supersede?.();
    supersede = null;
  };

  return {
    cancel,
    search(text) {
      cancel();
      const mine = token;
      if (!canSearch(text)) return Promise.resolve(null);
      const key = cacheKey(text);
      const hit = cache.get(key);
      if (hit) return Promise.resolve(hit);
      return new Promise<PlaceSuggestion[] | null>((resolve, reject) => {
        supersede = () => resolve(null);
        timer = setTimeout(async () => {
          timer = null;
          const local = localSearch(text);
          const finish = (items: PlaceSuggestion[], store: boolean) => {
            if (store) {
              cache.set(key, items);
              if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
            }
            abort = null;
            supersede = null;
            resolve(items);
          };
          if (clock() < remoteBlockedUntil) {
            // the live service is being left alone: offline answers only (not cached, so they are retried when it recovers)
            if (local.length > 0) return finish(mergeSuggestions(text, local, []), false);
            supersede = null;
            return reject(new Error('geocoder paused'));
          }
          const controller = new AbortController();
          abort = controller;
          let timedOut = false;
          const killer = setTimeout(() => { timedOut = true; controller.abort(); }, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
          try {
            const res = await doFetch(geocoderUrl(text, opts.baseUrl), { signal: controller.signal });
            if ((controller.signal.aborted && !timedOut) || mine !== token) return resolve(null);
            if (!res.ok) {
              if (res.status === 429 || res.status >= 500) remoteBlockedUntil = clock() + REMOTE_PAUSE_MS;
              throw new Error(`geocoder ${res.status}`);
            }
            const remote = parseRemote(await res.json());
            if ((controller.signal.aborted && !timedOut) || mine !== token) return resolve(null);
            finish(mergeSuggestions(text, local, remote), true);
          } catch (e) {
            if (mine !== token) return resolve(null);
            if (controller.signal.aborted && !timedOut) return resolve(null);
            remoteBlockedUntil = clock() + (timedOut ? REMOTE_PAUSE_MS / 3 : REMOTE_PAUSE_MS);
            // the live half failed: the offline answers are still good, so show them rather than an error
            if (local.length > 0) return finish(mergeSuggestions(text, local, []), false);
            supersede = null;
            reject(timedOut ? new Error('geocoder timeout') : e);
          } finally {
            clearTimeout(killer);
          }
        }, wait);
      });
    },
  };
}

/** The app-wide searcher: one cache for the whole session. */
let shared: PlaceSearcher | null = null;
export function sharedPlaceSearcher(): PlaceSearcher {
  return (shared ??= createPlaceSearcher());
}

/** Moves the highlighted option for a key press. Returns the new index (-1 = none), or null when the key is not for the list. */
export function nextActiveIndex(key: string, active: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return active < 0 || active >= count - 1 ? 0 : active + 1;
  if (key === 'ArrowUp') return active <= 0 ? count - 1 : active - 1;
  return null;
}
