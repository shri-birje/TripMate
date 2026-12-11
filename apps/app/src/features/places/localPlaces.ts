import data from './placesData.json';
import type { PlaceSuggestion } from './placesApi';

/**
 * The offline half of destination search: a compact dataset (about 90 KB, built by scripts/build-places.mjs from GeoNames, CC BY 4.0) of every
 * country, India's states and union territories, India's larger cities, the world's big cities and capitals, popular tourist destinations, and a few
 * well-known regions, with the old names people still use (Bangalore, Bombay, ...). It answers instantly, works without a connection, and is
 * what makes "Goa" and "Karnataka" find Goa and Karnataka. Coordinates are an approximate centre of the place, never a street address.
 */
export type PlaceKind = 'country' | 'state' | 'region' | 'city' | 'place';

interface Entry {
  name: string;
  names: string[]; // normalised name first, then normalised former names
  kind: PlaceKind;
  cc: string;
  area: string; // the state or region the place is in (may be empty)
  label: string; // "State/UT", "Island", ... shown under the name for places that are not plain cities
  pop: number;
  lat: number;
  lng: number;
}

type Row = (string | number | string[])[];
const D = data as unknown as { countryNames: Record<string, string>; countries: Row[]; states: Row[]; cities: Row[]; regions: Row[] };

/** Lower case, accents removed, punctuation turned to single spaces: "Zürich" and "zurich" and "Cote d'Ivoire" compare equal to what people type. */
export function normalise(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function countryName(cc: string): string {
  return D.countryNames[cc] ?? cc;
}

let entries: Entry[] | null = null;
function load(): Entry[] {
  if (entries) return entries;
  const out: Entry[] = [];
  const add = (name: string, aliases: string[], kind: PlaceKind, cc: string, area: string, label: string, pop: number, lat: number, lng: number) =>
    out.push({ name, names: [normalise(name), ...aliases.map(normalise)], kind, cc, area, label, pop, lat, lng });
  for (const r of D.countries) add(r[0] as string, r[4] as string[], 'country', r[1] as string, '', 'Country', 1e7, r[2] as number, r[3] as number);
  for (const r of D.states) add(r[0] as string, r[4] as string[], 'state', r[1] as string, '', 'State/UT', 5e6, r[2] as number, r[3] as number);
  for (const r of D.regions) add(r[0] as string, [], 'region', r[1] as string, '', r[4] as string, 0, r[2] as number, r[3] as number);
  const states = new Set(D.states.map((r) => `${normalise(r[0] as string)}|${r[1]}`));
  for (const r of D.cities) {
    // "Delhi" is both a union territory and a city: show it once, as the territory
    if (states.has(`${normalise(r[0] as string)}|${r[1]}`)) continue;
    add(r[0] as string, r[6] as string[], r[7] === 'place' ? 'place' : 'city', r[1] as string, r[2] as string, '', r[5] as number, r[3] as number, r[4] as number);
  }
  entries = out;
  return out;
}

/** How well a normalised query matches a normalised name: whole name, start of the name, start of a word in it, or (long queries) anywhere in it. */
export function matchStrength(q: string, name: string): number {
  if (name === q) return 1000;
  if (name.startsWith(q)) return 700;
  if (name.split(' ').some((w, i) => i > 0 && w.startsWith(q))) return 500;
  if (q.length >= 4 && name.includes(q)) return 250;
  return 0;
}

const KIND_BONUS: Record<PlaceKind, number> = { country: 60, state: 50, region: 30, place: 25, city: 0 };

/** The rank of a place for a query: how well the name matches, then what kind of place it is, how big it is, and a small lift for India. */
export function rank(strength: number, kind: PlaceKind, pop: number, cc: string): number {
  if (strength === 0) return 0;
  return strength + KIND_BONUS[kind] + Math.log10(Math.max(pop, 1)) * 5 + (cc === 'IN' ? 12 : 0);
}

function secondaryOf(e: Entry): string {
  const country = countryName(e.cc);
  if (e.kind === 'country') return 'Country';
  if (e.label) return `${e.label} · ${country}`;
  return [e.area, country].filter((x) => x && normalise(x) !== normalise(e.name)).join(', ');
}

function addressOf(e: Entry): string {
  if (e.kind === 'country') return e.name;
  return [e.name, e.area, countryName(e.cc)].filter((x, i, a) => x && a.findIndex((y) => normalise(y) === normalise(x)) === i).join(', ');
}

export interface Ranked extends PlaceSuggestion {
  rank: number;
  cc: string;
  kind: PlaceKind;
}

/** Instant, offline suggestions for what has been typed, best first. */
export function searchLocal(text: string, limit = 8): Ranked[] {
  const q = normalise(text);
  if (q.length < 2) return [];
  const hits: Ranked[] = [];
  for (const e of load()) {
    let s = 0;
    for (const n of e.names) s = Math.max(s, matchStrength(q, n));
    const r = rank(s, e.kind, e.pop, e.cc);
    if (r === 0) continue;
    hits.push({ id: `local:${e.cc}:${normalise(e.name)}:${e.area}`, name: e.name, secondary: secondaryOf(e), address: addressOf(e), lat: e.lat, lng: e.lng, rank: r, cc: e.cc, kind: e.kind });
  }
  return hits.sort((a, b) => b.rank - a.rank).slice(0, limit);
}
