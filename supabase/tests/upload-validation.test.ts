import { describe, expect, it } from 'vitest';
import { LIMITS, checkJpeg } from '../functions/validate-upload/jpegCheck';

/** The server-side picture check (supabase/functions/validate-upload), on synthetic JPEG bytes. */
const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const jfif = seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const sof = (w: number, h: number, marker = 0xc0) => seg(marker, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const sos = [0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0, 0x12, 0x34, 0x56];
const jpeg = (...parts: number[][]) => new Uint8Array([0xff, 0xd8, ...parts.flat(), ...sos, 0xff, 0xd9]);
/** An Exif segment whose first directory has the given tags (little-endian). */
const exif = (tags: number[]) => seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0, tags.length & 255, 0, ...tags.flatMap((t) => [t & 255, t >> 8, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0]), 0, 0, 0, 0]);

describe('checkJpeg', () => {
  it('accepts what the app sends: a complete JPEG of the expected size with no location data', () => {
    expect(checkJpeg(jpeg(jfif, sof(256, 256)), LIMITS.avatars!)).toEqual({ ok: true, width: 256, height: 256 });
    expect(checkJpeg(jpeg(jfif, sof(1280, 720, 0xc2)), LIMITS['trip-covers']!)).toEqual({ ok: true, width: 1280, height: 720 }); // progressive
  });
  it('accepts Exif that carries no location (for example only an orientation)', () => {
    expect(checkJpeg(jpeg(jfif, exif([0x0112]), sof(512, 512)), LIMITS.avatars!).ok).toBe(true);
  });
  it('rejects GPS location data', () => {
    expect(checkJpeg(jpeg(jfif, exif([0x0112, 0x8825]), sof(256, 256)), LIMITS.avatars!)).toEqual({ ok: false, reason: 'location_data' });
  });
  it('rejects anything that is not a JPEG, whatever it claims to be', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]);
    for (const b of [png, html, exe, new Uint8Array([]), new Uint8Array([0xff, 0xd8])]) expect(checkJpeg(b, LIMITS.avatars!)).toMatchObject({ ok: false, reason: 'not_jpeg' });
  });
  it('rejects a truncated file and a header that runs past the end', () => {
    const whole = jpeg(jfif, sof(256, 256));
    expect(checkJpeg(whole.slice(0, whole.length - 2), LIMITS.avatars!)).toEqual({ ok: false, reason: 'truncated' });
    expect(checkJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0xff, 0xd9]), LIMITS.avatars!)).toEqual({ ok: false, reason: 'truncated' });
  });
  it('rejects a picture with no declared size, and oversized dimensions (decompression abuse)', () => {
    expect(checkJpeg(jpeg(jfif), LIMITS.avatars!)).toEqual({ ok: false, reason: 'no_dimensions' });
    expect(checkJpeg(jpeg(jfif, sof(0, 0)), LIMITS.avatars!)).toEqual({ ok: false, reason: 'no_dimensions' });
    expect(checkJpeg(jpeg(jfif, sof(1025, 256)), LIMITS.avatars!)).toEqual({ ok: false, reason: 'too_large_dimensions' });
    expect(checkJpeg(jpeg(jfif, sof(65535, 65535)), LIMITS['trip-covers']!)).toEqual({ ok: false, reason: 'too_large_dimensions' });
  });
  it('never reads outside the buffer on garbage', () => {
    for (let n = 0; n < 200; n++) {
      const b = new Uint8Array(40 + (n % 30)).map((_, i) => (i < 3 ? [0xff, 0xd8, 0xff][i]! : (n * 31 + i * 17) & 255));
      expect(() => checkJpeg(b, LIMITS.avatars!)).not.toThrow();
    }
  });
});
