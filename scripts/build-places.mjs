/**
 * Builds the compact destination dataset used for as-you-type suggestions (apps/app/src/features/places/placesData.json).
 *
 *   node scripts/build-places.mjs <folder with the GeoNames files>
 *
 * Inputs (https://download.geonames.org/export/dump/, licence Creative Commons Attribution 4.0, https://creativecommons.org/licenses/by/4.0/):
 *   cities15000.txt, IN.txt, countryInfo.txt, admin1CodesASCII.txt
 * What is kept:
 *   countries (all), India's states and union territories, India's cities of 100 000+ people, the world's cities of 1 million+ and every national
 *   capital, plus a curated list of popular tourist destinations (looked up in the GeoNames files so their coordinates are real), plus a short list
 *   of well-known regions with hand-entered approximate centres. Alternative and former names are kept for the places people still call by an old
 *   name (Bangalore, Bombay, ...). Everything else is left to the live Open-Meteo search.
 * Coordinates are the place's centre (a country's is its capital's): an approximate point for weather and distance, never a street address.
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-places.mjs <geonames folder>');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean);
const rows = (f) => read(f).map((l) => l.split('\t'));
const num = (v) => Number(v);
const r3 = (v) => Math.round(v * 1000) / 1000;

const countries = new Map(); // cc -> { name, capital }
for (const l of read('countryInfo.txt')) {
  if (l.startsWith('#')) continue;
  const c = l.split('\t');
  countries.set(c[0], { name: c[4], capital: c[5] });
}
const admin1 = new Map();
for (const c of rows('admin1CodesASCII.txt')) admin1.set(c[0], c[2] || c[1]);

// GeoNames spells names with diacritics (Zürich, Mātherān); the app searches and shows plain letters, and a few places go by a better-known name.
const DISPLAY = { Zuerich: 'Zurich', Luzern: 'Lucerne', Panjim: 'Panaji', Madgaon: 'Margao', Lonavla: 'Lonavala', Dharamsala: 'Dharamshala', Kanniyakumari: 'Kanyakumari', Abu: 'Mount Abu', Ooty: 'Ooty', 'Bengaluru': 'Bengaluru' };
const shown = (p) => DISPLAY[p.ascii] ?? p.ascii;
// Automatic alternatives are switched off (see the slice below); this filter stays so enabling them later cannot admit codes or "State of X" forms.
const asciiAlias = (alts, name) =>
  alts
    .split(',')
    .filter((a) => /^[A-Za-z][A-Za-z .'-]{2,24}$/.test(a) && a.toLowerCase() !== name.toLowerCase() && !/^[A-Z]{2,5}$/.test(a) && !a.toLowerCase().includes(name.toLowerCase()) && !name.toLowerCase().includes(a.toLowerCase()))
    .slice(0, 0); // GeoNames' alternates are mostly foreign-language spellings and typos: only the curated FORMER names are kept as aliases

const world = rows('cities15000.txt').map((c) => ({ id: c[0], name: c[1], ascii: c[2], alts: c[3], lat: num(c[4]), lng: num(c[5]), fcode: c[7], cc: c[8], a1: c[10], pop: num(c[14]) }));
const india = rows('IN.txt').map((c) => ({ id: c[0], name: c[1], ascii: c[2], alts: c[3], lat: num(c[4]), lng: num(c[5]), fclass: c[6], fcode: c[7], cc: 'IN', a1: c[10], pop: num(c[14]) }));

// Names people still use for places that were renamed (or spelled another way). Key: the current GeoNames name.
const FORMER = {
  Bengaluru: ['Bangalore'], Mumbai: ['Bombay'], Kolkata: ['Calcutta'], Chennai: ['Madras'], Pune: ['Poona'], Kochi: ['Cochin'], Thiruvananthapuram: ['Trivandrum'],
  Varanasi: ['Banaras', 'Benares'], Mysuru: ['Mysore'], Belagavi: ['Belgaum'], Puducherry: ['Pondicherry'], Gurgaon: ['Gurugram'], Gurugram: ['Gurgaon'], Shimla: ['Simla'],
  Kozhikode: ['Calicut'], Hubballi: ['Hubli'], Mangaluru: ['Mangalore'], Vadodara: ['Baroda'], Prayagraj: ['Allahabad'], Alappuzha: ['Alleppey'], Ooty: ['Udhagamandalam', 'Ootacamund'],
  Odisha: ['Orissa'], Uttarakhand: ['Uttaranchal'], Kodagu: ['Coorg'], Madikeri: ['Coorg', 'Mercara'], Tiruchirappalli: ['Trichy'], Visakhapatnam: ['Vizag'], Panaji: ['Panjim'],
  Beijing: ['Peking'], 'Ho Chi Minh City': ['Saigon'], Istanbul: ['Constantinople'], 'Kyiv': ['Kiev'], Yangon: ['Rangoon'], Kathmandu: ['Katmandu'], 'Dhaka': ['Dacca'],
  'Delhi': ['New Delhi'], 'New Delhi': ['Delhi'], 'Mumbai Suburban': [],
};
// Places travellers search for by name; found in the GeoNames files (India's full file first, then the world file).
const TOURIST_IN = ['Manali', 'Shimla', 'Munnar', 'Ooty', 'Kodaikanal', 'Madikeri', 'Hampi', 'Gokarna', 'Alappuzha', 'Varkala', 'Rishikesh', 'Haridwar', 'Leh', 'Darjeeling', 'Gangtok', 'Pushkar', 'Udaipur', 'Jaisalmer', 'Agra', 'Mahabaleshwar', 'Lonavala', 'Panaji', 'Margao', 'Calangute', 'Puducherry', 'Mussoorie', 'Nainital', 'Dharamshala', 'Kasol', 'Coonoor', 'Wayanad', 'Kovalam', 'Mount Abu', 'Auli', 'Digha', 'Puri', 'Konark', 'Hospet', 'Chikmagalur', 'Dandeli', 'Udupi', 'Kumta', 'Pahalgam', 'Gulmarg', 'Srinagar', 'Kargil', 'Port Blair', 'Ayodhya', 'Amritsar', 'Bodh Gaya', 'Tirupati', 'Rameswaram', 'Kanyakumari', 'Mahabalipuram', 'Alibag', 'Lavasa', 'Matheran', 'Shirdi', 'Nashik', 'Aurangabad', 'Mandu', 'Orchha', 'Pachmarhi'];
const TOURIST_WORLD = ['Bali', 'Denpasar', 'Phuket', 'Pattaya', 'Krabi', 'Chiang Mai', 'Bangkok', 'Kuala Lumpur', 'Singapore', 'Hanoi', 'Ho Chi Minh City', 'Siem Reap', 'Colombo', 'Kandy', 'Male', 'Kathmandu', 'Pokhara', 'Thimphu', 'Dubai', 'Abu Dhabi', 'Doha', 'Muscat', 'Istanbul', 'Cairo', 'Marrakesh', 'Cape Town', 'Nairobi', 'London', 'Paris', 'Rome', 'Venice', 'Florence', 'Barcelona', 'Madrid', 'Lisbon', 'Amsterdam', 'Berlin', 'Prague', 'Vienna', 'Budapest', 'Zurich', 'Geneva', 'Lucerne', 'Athens', 'Reykjavik', 'Edinburgh', 'Dublin', 'New York City', 'Los Angeles', 'San Francisco', 'Las Vegas', 'Miami', 'Honolulu', 'Toronto', 'Vancouver', 'Mexico City', 'Cancun', 'Rio de Janeiro', 'Buenos Aires', 'Lima', 'Sydney', 'Melbourne', 'Auckland', 'Queenstown', 'Tokyo', 'Kyoto', 'Osaka', 'Seoul', 'Hong Kong', 'Macau', 'Taipei', 'Bali'];
// Well-known regions that GeoNames does not list as a city. Centres entered by hand (approximate), country by ISO code.
const REGIONS = [
  ['Bali', 'ID', -8.34, 115.09, 'Island'], ['Tuscany', 'IT', 43.35, 11.03, 'Region'], ['Andalusia', 'ES', 37.39, -5.0, 'Region'], ['Provence', 'FR', 43.94, 5.95, 'Region'],
  ['Scottish Highlands', 'GB', 57.4, -4.8, 'Region'], ['Patagonia', 'AR', -43.0, -69.0, 'Region'], ['Kashmir Valley', 'IN', 34.08, 74.8, 'Region'], ['Spiti Valley', 'IN', 32.25, 78.0, 'Region'],
  ['Kodagu (Coorg)', 'IN', 12.42, 75.74, 'District'], ['Konkan', 'IN', 17.0, 73.4, 'Region'], ['Western Ghats', 'IN', 14.0, 75.0, 'Region'], ['Andaman Islands', 'IN', 11.74, 92.66, 'Islands'], ['Lakshadweep', 'IN', 10.57, 72.64, 'Islands'],
  ['Santorini', 'GR', 36.39, 25.46, 'Island'], ['Interlaken', 'CH', 46.686, 7.863, 'Town'], ['Khajuraho', 'IN', 24.85, 79.92, 'Town'], ['Thekkady', 'IN', 9.6, 77.16, 'Town'], ['Jim Corbett National Park', 'IN', 29.53, 78.77, 'Park'], ['Ranthambore National Park', 'IN', 26.02, 76.5, 'Park'],
  ['Badami', 'IN', 15.915, 75.68, 'Town'], ['Havelock Island (Swaraj Dweep)', 'IN', 11.97, 92.99, 'Island'], ['McLeod Ganj', 'IN', 32.24, 76.32, 'Town'], ['Murudeshwar', 'IN', 14.09, 74.49, 'Town'],
  ['Rann of Kutch', 'IN', 23.85, 69.8, 'Region'], ['Sundarbans', 'IN', 21.95, 89.18, 'Region'], ['Malabar Coast', 'IN', 11.5, 75.6, 'Region'],
];

const out = { countries: [], states: [], cities: [], regions: [] };
const seenCity = new Set();
const key = (n, cc, a) => `${n}|${cc}|${a}`.toLowerCase();
const aliasesFor = (name, alts) => [...new Set([...(FORMER[name] ?? []), ...asciiAlias(alts, name)])].slice(0, 4);

// countries: coordinates of the capital
const capitalOf = (cc) => {
  const cap = countries.get(cc)?.capital;
  return world.find((c) => c.cc === cc && (c.name === cap || c.ascii === cap)) ?? world.filter((c) => c.cc === cc).sort((a, b) => b.pop - a.pop)[0];
};
for (const [cc, c] of countries) {
  const cap = capitalOf(cc);
  if (!cap) continue; // tiny territories with no city of 15 000
  const al = { 'United States': ['USA', 'America'], 'United Kingdom': ['UK', 'Britain', 'England'], 'United Arab Emirates': ['UAE'], 'Czechia': ['Czech Republic'], 'Myanmar': ['Burma'], 'Türkiye': ['Turkey'], 'Turkey': ['Turkiye'], 'South Korea': ['Korea'], 'The Netherlands': ['Holland', 'Netherlands'], 'Switzerland': [] }[c.name] ?? [];
  out.countries.push([c.name, cc, r3(cap.lat), r3(cap.lng), al]);
}
// India: states and union territories (feature code ADM1 in IN.txt)
for (const p of india.filter((p) => p.fcode === 'ADM1')) {
  const name = admin1.get(`IN.${p.a1}`) ?? p.ascii;
  out.states.push([name, 'IN', r3(p.lat), r3(p.lng), aliasesFor(name, p.alts)]);
}
const stateName = (cc, a1) => admin1.get(`${cc}.${a1}`) ?? '';
const addCity = (p, kind) => {
  const name = shown(p);
  const k = key(name, p.cc, p.a1);
  if (seenCity.has(k)) return;
  seenCity.add(k);
  out.cities.push([name, p.cc, stateName(p.cc, p.a1), r3(p.lat), r3(p.lng), p.pop, aliasesFor(name, p.alts), kind]);
};
for (const p of india.filter((p) => /^PPL/.test(p.fcode) && p.pop >= 100000)) addCity(p, 'city');
for (const p of world.filter((p) => p.cc !== 'IN' && (p.pop >= 1000000 || p.fcode === 'PPLC'))) addCity(p, 'city');
const best = (list) => list.sort((a, b) => b.pop - a.pop)[0];
const missing = [];
for (const n of TOURIST_IN) {
  const hit = best(india.filter((p) => (shown(p) === n || p.ascii === n) && /^PPL|^ADM2|^ADM3/.test(p.fcode)));
  if (hit) addCity(hit, 'place'); else missing.push(n);
}
for (const n of TOURIST_WORLD) {
  const hit = best(world.filter((p) => shown(p) === n || p.ascii === n));
  if (hit) addCity(hit, 'place'); else if (!REGIONS.some((r) => r[0] === n)) missing.push(n);
}
for (const [n, cc, lat, lng, label] of REGIONS) out.regions.push([n, cc, lat, lng, label]);
// the aliases a person types that GeoNames keeps only as a long list
const popOf = (e) => e[5] ?? 0;
out.cities.sort((a, b) => popOf(b) - popOf(a));

const result = {
  version: 1,
  source: 'GeoNames (https://www.geonames.org), licence CC BY 4.0, plus hand-entered centres for a few well-known regions',
  countryNames: Object.fromEntries([...countries].map(([cc, c]) => [cc, c.name])),
  ...out,
};
const target = path.resolve('apps/app/src/features/places/placesData.json');
fs.writeFileSync(target, JSON.stringify(result));
console.log(`countries ${out.countries.length}, states ${out.states.length}, cities ${out.cities.length}, regions ${out.regions.length}; ${(fs.statSync(target).size / 1024).toFixed(0)} KB`);
if (missing.length) console.log('not found in the GeoNames files (left to the live search):', missing.join(', '));
