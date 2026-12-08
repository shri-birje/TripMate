/**
 * Profile photos (M8, docs/PROFILE_PHOTO_PROPOSAL.md). Pure rules first, then the storage calls. The database and the Storage policies are the
 * real enforcement (migration #17: a private bucket, JPEG only, 512 KB, own folder only, read by the owner and people sharing an active trip).
 * These checks give friendly early answers; they are never the only protection.
 */

export const AVATAR_BUCKET = 'avatars';
export const AVATAR_MAX_BYTES = 512 * 1024;
export const AVATAR_SIDE_PX = 256; // the stored photo is a 256 x 256 centre crop
export const AVATAR_INPUT_MAX_BYTES = 8 * 1024 * 1024; // what we accept from the picker before re-encoding
export const AVATAR_QUALITY = 0.8;
export const AVATAR_SIGNED_URL_SECONDS = 3600; // one hour; re-signed when needed, never stored

export type AvatarProblem = 'type' | 'too_large' | 'too_small' | 'unreadable';

const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/** The first bytes must be a JPEG, whatever the file says it is. PNG and WebP are accepted at the picker and re-encoded to JPEG. */
export function sniffImageType(head: Uint8Array): 'jpeg' | 'png' | 'webp' | null {
  if (head.length >= 3 && JPEG_MAGIC.every((b, i) => head[i] === b)) return 'jpeg';
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
  if (head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'webp';
  return null;
}

/** Friendly checks on the picked image before it is re-encoded. */
export function checkPickedImage(input: { bytes: number; width: number | null; height: number | null; head: Uint8Array }): { ok: true } | { ok: false; problem: AvatarProblem; message: string } {
  if (sniffImageType(input.head) === null) return { ok: false, problem: 'type', message: 'Choose a JPEG, PNG or WebP photo.' };
  if (input.bytes > AVATAR_INPUT_MAX_BYTES) return { ok: false, problem: 'too_large', message: 'That photo is too large. Choose one under 8 MB.' };
  if (input.width === null || input.height === null) return { ok: false, problem: 'unreadable', message: "We couldn't read that photo. Try another." };
  if (Math.min(input.width, input.height) < 64) return { ok: false, problem: 'too_small', message: 'That photo is too small. Choose one at least 64 pixels across.' };
  return { ok: true };
}

/** The storage path for a person's photo: their own folder, a new unique name each time (so a replaced photo is never served stale). */
export function avatarObjectPath(userId: string, uniqueName: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(userId) || !/^[0-9a-f-]{36}$/i.test(uniqueName)) throw new Error('invalid avatar path');
  return `${userId.toLowerCase()}/${uniqueName.toLowerCase()}.jpg`;
}

/** The shape the database accepts for profiles.avatar_path. */
export const AVATAR_PATH_PATTERN = /^[0-9a-f-]{36}\/[0-9a-f-]{36}[.]jpg$/i;

/** A plain user-facing sentence for a storage failure. Never includes a path, a URL or a token. */
export function avatarFailureMessage(kind: 'upload' | 'remove' | 'read' | 'network'): string {
  switch (kind) {
    case 'upload':
      return "The photo couldn't be saved, so your old photo is still in place. Try again.";
    case 'remove':
      return "The photo couldn't be removed. Try again.";
    case 'read':
      return "The photo couldn't be shown right now.";
    case 'network':
      return "Can't reach the server. Check your internet connection and try again.";
  }
}

/** Sizes in the status line: whole kilobytes. */
export const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
