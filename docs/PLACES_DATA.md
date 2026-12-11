# Destination search data (sources, licence, size, quality)

Destination suggestions combine two sources. Nothing in either is a street address: a suggestion is a place name with at most its state/region and country,
and the stored coordinates are an approximate centre of that place (a country's is its capital's).

| Half | What it is | Works offline | Cost |
|---|---|---|---|
| Offline dataset | `apps/app/src/features/places/placesData.json` (about 93 KB), built by `scripts/build-places.mjs` | yes, instant | none |
| Live search | Open-Meteo geocoding API (`geocoding-api.open-meteo.com`) | no | free, no key, fair-use limits |

## Offline dataset

* **Source:** GeoNames (<https://www.geonames.org>), files `cities15000.txt`, `IN.txt`, `countryInfo.txt`, `admin1CodesASCII.txt` from
  <https://download.geonames.org/export/dump/>, downloaded 2026-12-11.
* **Licence:** Creative Commons Attribution 4.0 (<https://creativecommons.org/licenses/by/4.0/>). The attribution line shown under the suggestion list is
  "Place data: GeoNames (CC BY 4.0). Live search: Open-Meteo.com". Redistribution is allowed with that credit.
* **Contents (1 265 cities, 244 countries, 36 states/UTs, 26 regions):** every country (coordinates of its capital); India's states and union territories;
  India's cities of 100 000+ people; the world's cities of 1 million+ and every national capital; about 130 curated tourist destinations (looked up in the
  GeoNames files so their coordinates are real); and 26 well-known regions or small places GeoNames does not list as cities (Bali, Tuscany, Spiti Valley,
  Santorini, Interlaken, Jim Corbett National Park, ...), whose centres were **entered by hand and are approximate**.
* **Alternative names:** only a curated list is kept (Bangalore, Bombay, Calcutta, Madras, Poona, Cochin, Trivandrum, Benares, Mysore, Belgaum, Pondicherry,
  Gurgaon, Simla, Orissa, Coorg, Peking, Saigon, Constantinople, ...). GeoNames' own alternate names were not used: they are mostly foreign-language spellings and typos.
* **Plain letters:** names are stored without accents (Zürich shown as Zurich) because that is what people type; matching also ignores case and accents.
* **Rebuild:** download the four files into a folder and run `node scripts/build-places.mjs <folder>`. The build prints anything it could not find.

## Ranking and merging (`localPlaces.ts`, `placesApi.ts`)

1. Match strength: whole name (exact) > start of the name > start of a later word > anywhere (queries of 4+ letters).
2. Then the kind of place (country, state, region, tourist destination, city), a small lift for larger places, and a small lift for India (it never hides other countries).
3. A live result is kept only if its name really matches what was typed (this removes the API's fuzzy matches such as Genoa for "Goa"), is dropped when the offline
   data already has that place (same name within about 80 km), and is ranked by the same rules. One typo is tolerated for queries of 5+ letters.
4. Debounce 350 ms, the previous request is aborted, stale answers are ignored, answers are cached per query for the session (50 queries), 8 s timeout.
5. A server error, rate limit (429) or timeout pauses the live half for 60 s (20 s after a timeout); the offline answers keep appearing, so an outage never shows
   "suggestions unavailable" for places the dataset knows. Typing a venue or street still works: the field accepts any text and stores no coordinates for it.

## Quality results

Offline (unit tests, `placesQuality.test.ts`) and a real run of the app's own searcher against the live Open-Meteo service (`npx tsx scripts/check-places-live.ts`,
2026-12-11, real HTTP requests, first result checked, not just the status code):

| Typed | First result |
|---|---|
| Goa | Goa — State/UT · India (Genoa no longer appears) |
| Karnataka, Kerala, Maharashtra, Tamil Nadu, Delhi | the state/UT, India |
| Bengaluru (and "Bangalore"), Belagavi (and "Belgaum"), Mumbai (and "Bombay"), Manali | the city, India |
| London, Paris, Dubai, Tokyo | the well-known city first; other places of that name follow |
| Switzerland | Switzerland — Country |

All 15 returned the expected place first.
