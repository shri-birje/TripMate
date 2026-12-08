/**
 * The trip cover catalogue keys (bundled photo slugs). MUST equal the slugs in apps/app/assets/photos/credits.json and the rows of
 * the database table trip_cover_catalogue; tripCovers.test.ts checks the first. null = automatic (the app picks a stable default).
 */
export const COVER_KEYS = [
  'beach-1',
  'beach-2',
  'beach-3',
  'beach-4',
  'beach-5',
  'palms-1',
  'palms-2',
  'cliffs-1',
  'cliffs-2',
  'island-1',
  'island-2',
  'mountain-1',
  'mountain-2',
  'mountain-3',
  'snow-1',
  'snow-2',
  'forest-1',
  'forest-2',
  'waterfall-1',
  'waterfall-2',
  'lake-1',
  'lake-2',
  'lake-3',
  'countryside-1',
  'countryside-2',
  'plantation-1',
  'plantation-2',
  'road-1',
  'road-2',
  'desert-1',
  'desert-2',
  'heritage-1',
  'heritage-2',
  'heritage-3',
  'city-1',
  'city-2',
  'city-3',
  'camping-1',
  'camping-2',
] as const;

export type CoverKey = (typeof COVER_KEYS)[number];

export function isCoverKey(v: unknown): v is CoverKey {
  return typeof v === 'string' && (COVER_KEYS as readonly string[]).includes(v);
}
