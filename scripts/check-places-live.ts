/**
 * Real-provider check of destination search: runs the app's own searcher (offline dataset + live Open-Meteo) for the places that mattered on a
 * physical phone and prints what a person would see. It sends only these place names to the free geocoder. Run: npx tsx scripts/check-places-live.ts
 */
import { createPlaceSearcher } from '../apps/app/src/features/places/placesApi';

const QUERIES = ['Goa', 'Karnataka', 'Kerala', 'Maharashtra', 'Tamil Nadu', 'Delhi', 'Bengaluru', 'Belagavi', 'Mumbai', 'Manali', 'London', 'Paris', 'Dubai', 'Tokyo', 'Switzerland'];
async function main() {
  let failed = 0;
  for (const q of QUERIES) {
    const searcher = createPlaceSearcher({ debounceMs: 0 });
    const t0 = Date.now();
    const r = await searcher.search(q).catch((e: Error) => { console.log(`${q}: FAILED ${e.message}`); return null; });
    if (!r?.length) { failed++; continue; }
    console.log(`${q} (${Date.now() - t0} ms): ${r.slice(0, 4).map((x) => `${x.name} [${x.secondary}]`).join(' | ')}`);
    if (r[0]!.name.toLowerCase() !== q.toLowerCase() && !(q === 'Bengaluru' || q === 'Belagavi')) { failed++; console.log(`  !! first result is not ${q}`); }
  }
  console.log(failed === 0 ? 'ALL 15 OK' : `${failed} problem(s)`);
}
void main();
