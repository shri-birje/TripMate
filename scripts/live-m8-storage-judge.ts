/** Pure helpers for the M8 live Storage check (live-m8-storage.ts). No network; unit-tested in live-m8-storage-judge.test.ts. */

export interface Outcome {
  error: { message: string } | null;
  data?: unknown;
}

/** The three accounts must be arranged so that the checks mean something: owner and peer share EXACTLY one trip, the stranger shares none. */
export function sharedTripVerdict(owner: readonly string[], peer: readonly string[], stranger: readonly string[]): string | null {
  const o = new Set(owner);
  const shared = (other: readonly string[]) => other.filter((t) => o.has(t));
  if (owner.length === 0) return 'the owner is on no trip';
  if (shared(peer).length !== 1) return `the owner and the peer must share EXACTLY one trip (they share ${shared(peer).length})`;
  if (shared(stranger).length !== 0) return `the stranger must share no trip with the owner (they share ${shared(stranger).length})`;
  return null;
}

/** A refusal is a returned error, or a "removed" list that is empty (Storage reports a row-level-security refusal on delete that way). */
export function wasRefused(o: Outcome, kind: 'write' | 'remove' = 'write'): boolean {
  if (o.error) return true;
  if (kind === 'remove') return Array.isArray(o.data) && o.data.length === 0;
  return false;
}

/** A signed link must work before it expires and fail after. Status codes come from a real fetch with no cache. */
export function expiryVerdict(statusBefore: number, statusAfter: number): { workedBefore: boolean; deadAfter: boolean } {
  return { workedBefore: statusBefore === 200, deadAfter: statusAfter >= 400 && statusAfter < 500 };
}

/** A tiny valid 1x1 JPEG (base64), used as the object body for the allowed-type check. */
export const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

/** A body larger than the 512 KB bucket limit that still starts like a JPEG. */
export function oversizedJpeg(bytes = 600 * 1024): Uint8Array {
  const b = new Uint8Array(bytes);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  return b;
}

/** Object paths must be "<user id>/<uuid>.jpg". */
export const ownPath = (userId: string, id: string) => `${userId}/${id}.jpg`;
