/**
 * Server-side check of an uploaded picture, as pure code (no network, no Deno), so it is unit-tested. It reads the actual bytes, never what the uploader
 * claimed. Checks: a complete JPEG (SOI, a valid chain of segments, a frame header with 8-bit precision and 1 or 3 components, a scan, and an end marker),
 * sane dimensions (decompression-size guard), and no GPS location in the Exif or XMP metadata.
 *
 * It does NOT re-encode the picture, so it cannot prove that every pixel is a decodable image; it does not strip other metadata (camera make, serial numbers).
 * The app re-encodes every picture on the phone, which removes metadata for legitimate uploads; this check is the server-side backstop for uploads that did not
 * come from the app. Limits and gaps are listed in docs/PHOTO_STORAGE_SECURITY.md.
 */
export interface JpegLimits {
  maxWidth: number;
  maxHeight: number;
  /** Largest file accepted, in bytes (the bucket limit is enforced by Storage too; this is the second check). */
  maxBytes: number;
}
export type JpegReason = 'not_jpeg' | 'truncated' | 'malformed' | 'no_frame' | 'bad_frame' | 'no_scan' | 'too_large' | 'too_large_dimensions' | 'location_data';
export type JpegVerdict = { ok: true; width: number; height: number } | { ok: false; reason: JpegReason };

export const LIMITS: Record<string, JpegLimits> = {
  avatars: { maxWidth: 1024, maxHeight: 1024, maxBytes: 512 * 1024 },
  'trip-covers': { maxWidth: 2560, maxHeight: 1440, maxBytes: 1024 * 1024 },
};

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const u16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;

/** True when an Exif segment's first directory (IFD0) holds the GPS pointer tag 0x8825. Every read is bounds-checked. */
function exifHasGps(b: Uint8Array, start: number, end: number): boolean {
  const t = start + 6; // after "Exif\0\0"
  if (t + 8 > end) return false;
  const little = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!little && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return false;
  const r16 = (o: number) => (little ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
  const r32 = (o: number) => (little ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0);
  const ifd = t + r32(t + 4);
  if (ifd < t || ifd + 2 > end) return false;
  const n = r16(ifd);
  if (ifd + 2 + n * 12 > end) return false; // the directory must fit in the segment
  for (let i = 0; i < n; i++) if (r16(ifd + 2 + i * 12) === 0x8825) return true;
  return false;
}

const ascii = (b: Uint8Array, s: number, e: number) => String.fromCharCode(...b.subarray(s, Math.min(e, s + 4096)));

export function checkJpeg(b: Uint8Array, limits: JpegLimits): JpegVerdict {
  if (b.length > limits.maxBytes) return { ok: false, reason: 'too_large' };
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return { ok: false, reason: 'not_jpeg' };
  if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return { ok: false, reason: 'truncated' };

  let i = 2;
  let frame: { width: number; height: number } | null = null;
  let sawScan = false;
  while (i < b.length - 2) {
    if (b[i] !== 0xff) return { ok: false, reason: 'malformed' };
    const marker = b[i + 1]!;
    if (marker === 0xff) { i += 1; continue; } // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // standalone markers
    if (i + 4 > b.length) return { ok: false, reason: 'truncated' };
    const len = u16(b, i + 2);
    if (len < 2 || i + 2 + len > b.length) return { ok: false, reason: 'truncated' };
    const body = i + 4;
    const end = i + 2 + len;
    if (marker === 0xe1) {
      if (end - body >= 6 && ascii(b, body, body + 6) === 'Exif\0\0' && exifHasGps(b, body, end)) return { ok: false, reason: 'location_data' };
      if (ascii(b, body, end).includes('http://ns.adobe.com/xap/1.0/') && /GPS/i.test(ascii(b, body, end))) return { ok: false, reason: 'location_data' };
    }
    if (SOF.has(marker)) {
      if (frame) return { ok: false, reason: 'bad_frame' }; // one frame only
      if (end - body < 6) return { ok: false, reason: 'bad_frame' };
      const precision = b[body]!;
      const height = u16(b, body + 1);
      const width = u16(b, body + 3);
      const components = b[body + 5]!;
      if (precision !== 8 || (components !== 1 && components !== 3) || width < 1 || height < 1) return { ok: false, reason: 'bad_frame' };
      frame = { width, height };
    }
    if (marker === 0xda) {
      if (!frame) return { ok: false, reason: 'no_frame' };
      // the scan must hold data: at least one byte of entropy-coded data before the end marker
      if (b.length - 2 - end < 2) return { ok: false, reason: 'no_scan' };
      sawScan = true;
      break;
    }
    i = end;
  }
  if (!frame) return { ok: false, reason: 'no_frame' };
  if (!sawScan) return { ok: false, reason: 'no_scan' };
  if (frame.width > limits.maxWidth || frame.height > limits.maxHeight) return { ok: false, reason: 'too_large_dimensions' };
  return { ok: true, width: frame.width, height: frame.height };
}
