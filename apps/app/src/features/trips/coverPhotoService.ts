/**
 * Custom trip cover photographs: the rules the app applies before and after Storage (migration #27 enforces them again on the server).
 * Limits chosen: 1280 x 720 JPEG (16:9, sharp on a wide desktop card, small on a phone), at most 900 KB on our side (the bucket allows 1 MB),
 * one stored file per trip (the replaced file is deleted), signed links valid for one hour.
 */
export const COVER_BUCKET = 'trip-covers';
export const COVER_MAX_BYTES = 900 * 1024;
export const COVER_SIGNED_URL_SECONDS = 900; // 15 minutes: a former member's already-fetched link stops working quickly; re-signed when needed, never stored
export const COVER_PATH_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$/;

/** "<trip id>/<unique name>.jpg": always inside the trip's own folder, always a new name (so a replaced photo is never served stale). */
export function tripCoverObjectPath(tripId: string, uniqueName: string): string {
  return `${tripId.toLowerCase()}/${uniqueName.toLowerCase()}.jpg`;
}

export type CoverFailure = 'upload' | 'save' | 'remove' | 'network' | 'archived' | 'not_admin';

export function coverFailureMessage(kind: CoverFailure): string {
  switch (kind) {
    case 'network':
      return "Can't reach the server. Check your internet connection and try again. Your current cover is unchanged.";
    case 'archived':
      return 'This trip is archived, so its cover cannot be changed. Restore the trip first.';
    case 'not_admin':
      return 'Only a trip administrator can change the cover photo.';
    case 'remove':
      return "We couldn't remove the cover photo. Please try again.";
    default:
      return "We couldn't save the cover photo. Your current cover is unchanged. Please try again.";
  }
}

/** Maps a server error text to a failure kind (the database's plain tokens, or a network problem). */
export function classifyCoverError(message: string): CoverFailure {
  if (/failed to fetch|network request failed|load failed|networkerror/i.test(message)) return 'network';
  if (/trip_archived/.test(message)) return 'archived';
  if (/not_admin|trip_not_found|row-level security|not authorized|unauthorized/i.test(message)) return 'not_admin';
  return 'save';
}
