/**
 * Server-side check of an uploaded picture, as pure code (no network, no Deno) so it is unit-tested. It looks at the actual bytes, not at what the
 * uploader claimed: the file must be a complete JPEG (starts FFD8FF, ends FFD9), declare sane dimensions, and must not carry GPS location data.
 * The app already sends a freshly re-encoded 256 px / 1280x720 JPEG with no metadata, so every legitimate upload passes; anything else was made by a
 * modified client.
 */
export interface JpegLimits {
  maxWidth: number;
  maxHeight: number;
}
export type JpegVerdict = { ok: true; width: number; height: number } | { ok: false; reason: 'not_jpeg' | 'truncated' | 'no_dimensions' | 'too_large_dimensions' | 'location_data' };

export const LIMITS: Record<string, JpegLimits> = {
  avatars: { maxWidth: 1024, maxHeight: 1024 },
  'trip-covers': { maxWidth: 2560, maxHeight: 1440 },
};

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** True when an Exif segment's first directory holds the GPS pointer (tag 0x8825). */
function exifHasGps(b: Uint8Array, start: number, end: number): boolean {
  // segment data: "Exif\0\0" then a TIFF header
  const t = start + 6;
  if (end - t < 8) return false;
  const little = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!little && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return false;
  const u16 = (o: number) => (little ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
  const u32 = (o: number) => (little ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0);
  const ifd = t + u32(t + 4);
  if (ifd + 2 > end) return false;
  const n = u16(ifd);
  for (let i = 0; i < n && ifd + 2 + i * 12 + 12 <= end; i++) if (u16(ifd + 2 + i * 12) === 0x8825) return true;
  return false;
}

export function checkJpeg(b: Uint8Array, limits: JpegLimits): JpegVerdict {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return { ok: false, reason: 'not_jpeg' };
  if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return { ok: false, reason: 'truncated' };
  let width = 0;
  let height = 0;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return { ok: false, reason: 'not_jpeg' };
    const marker = b[i + 1]!;
    if (marker === 0xff) { i += 1; continue; } // fill byte
    if (marker === 0xd9 || marker === 0xda) break; // end of image, or the picture data begins: the headers are done
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (len < 2 || i + 2 + len > b.length) return { ok: false, reason: 'truncated' };
    const body = i + 4;
    const end = i + 2 + len;
    if (marker === 0xe1 && end - body >= 6 && b[body] === 0x45 && b[body + 1] === 0x78 && b[body + 2] === 0x69 && b[body + 3] === 0x66 && exifHasGps(b, body, end)) return { ok: false, reason: 'location_data' };
    if (SOF.has(marker) && end - body >= 5) {
      height = (b[body + 1]! << 8) | b[body + 2]!;
      width = (b[body + 3]! << 8) | b[body + 4]!;
    }
    i = end;
  }
  if (width < 1 || height < 1) return { ok: false, reason: 'no_dimensions' };
  if (width > limits.maxWidth || height > limits.maxHeight) return { ok: false, reason: 'too_large_dimensions' };
  return { ok: true, width, height };
}
