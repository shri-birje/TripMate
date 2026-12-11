import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_MAX_BYTES, PHOTO_MESSAGES, base64ToBytes, checkPickedImage } from './avatarService';

// ---- the two native modules are replaced by fakes so the logic around them can be tested
const launch = vi.fn();
const requestPermission = vi.fn();
const saveAsync = vi.fn();
const render = vi.fn();
vi.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...a: unknown[]) => launch(...a),
  requestMediaLibraryPermissionsAsync: (...a: unknown[]) => requestPermission(...a),
}));
vi.mock('expo-image-manipulator', () => {
  const chain = { crop: () => chain, resize: () => chain, renderAsync: (...a: unknown[]) => render(...a) };
  return { ImageManipulator: { manipulate: () => chain }, SaveFormat: { JPEG: 'jpeg' } };
});

import { cropToJpeg, pickPhoto } from './pickPhoto';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5]);
// a tiny independent encoder (the test does not use the decoder it checks)
function toBase64(b: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = ((b[i] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + (i + 1 < b.length ? alphabet[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? alphabet[n & 63]! : '=');
  }
  return out;
}
const asset = (over: Record<string, unknown> = {}) => ({ uri: 'file:///cache/photo.jpg', width: 800, height: 600, fileSize: 200_000, mimeType: 'image/jpeg', ...over });

beforeEach(() => {
  launch.mockReset();
  requestPermission.mockReset();
  saveAsync.mockReset();
  render.mockReset();
  render.mockResolvedValue({ saveAsync });
  saveAsync.mockResolvedValue({ uri: 'file:///cache/out.jpg', base64: toBase64(JPEG_BYTES) });
  vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).buffer })));
});

describe('pickPhoto (step 1: choose and check; phone and web)', () => {
  it('opens the picker WITHOUT asking for any permission (the system picker needs none) and does not crop or upload', async () => {
    launch.mockResolvedValue({ canceled: false, assets: [asset()] });
    const r = await pickPhoto();
    expect(r).toEqual({ ok: true, photo: { uri: 'file:///cache/photo.jpg', width: 800, height: 600 } });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled(); // nothing is processed until the person presses Done in the crop editor
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ['images'], allowsMultipleSelection: false, allowsEditing: false, exif: false }));
  });
  it('cancelling is not an error and changes nothing', async () => {
    launch.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickPhoto()).toEqual({ ok: false, problem: 'cancelled', message: '' });
    expect(render).not.toHaveBeenCalled();
  });
  it('explains a denied photo permission in plain words', async () => {
    launch.mockRejectedValue(Object.assign(new Error('Missing permission: READ_MEDIA_IMAGES was not granted'), { code: 'E_MISSING_PERMISSION' }));
    expect(await pickPhoto()).toEqual({ ok: false, problem: 'no_access', message: PHOTO_MESSAGES.noAccess });
  });
  it('gives a generic message when the picker cannot open', async () => {
    launch.mockRejectedValue(new Error('Activity not found'));
    expect(await pickPhoto()).toEqual({ ok: false, problem: 'failed', message: PHOTO_MESSAGES.openFailed });
  });
  it('accepts a HEIC photo when its bytes are unreadable but the picker declared an image type', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('cannot read content address');
    }));
    launch.mockResolvedValue({ canceled: false, assets: [asset({ mimeType: 'image/heic' })] });
    expect((await pickPhoto()).ok).toBe(true);
  });
  it('refuses a file that is not an image', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new TextEncoder().encode('%PDF-1.7 not a photo').buffer })));
    launch.mockResolvedValue({ canceled: false, assets: [asset({ mimeType: 'application/pdf' })] });
    const r = await pickPhoto();
    expect(!r.ok && r.problem).toBe('type');
  });
  it('refuses an oversized original and a tiny image', async () => {
    launch.mockResolvedValue({ canceled: false, assets: [asset({ fileSize: 9 * 1024 * 1024 })] });
    expect((await pickPhoto()).ok).toBe(false);
    launch.mockResolvedValue({ canceled: false, assets: [asset({ width: 40, height: 40 })] });
    const tiny = await pickPhoto();
    expect(!tiny.ok && tiny.problem).toBe('too_small');
  });
});

describe('cropToJpeg (step 3: after Done)', () => {
  const photo = { uri: 'file:///cache/photo.jpg', width: 800, height: 600 };
  const rect = { originX: 100, originY: 0, width: 600, height: 600 };
  const out = { w: 256, h: 256 };
  it('returns the compressed JPEG, below the limit', async () => {
    const r = await cropToJpeg(photo, rect, out, AVATAR_MAX_BYTES);
    expect(r.ok && r.bytes).toBe(JPEG_BYTES.length);
  });
  it('says so when the image processor fails, and keeps the old photo (nothing is returned to upload)', async () => {
    render.mockRejectedValue(new Error('decode failed'));
    expect(await cropToJpeg(photo, rect, out, AVATAR_MAX_BYTES)).toEqual({ ok: false, problem: 'failed', message: PHOTO_MESSAGES.processFailed });
  });
  it('refuses output that is not a JPEG', async () => {
    saveAsync.mockResolvedValue({ uri: 'x', base64: toBase64(new Uint8Array([1, 2, 3, 4])) });
    const r = await cropToJpeg(photo, rect, out, AVATAR_MAX_BYTES);
    expect(!r.ok && r.problem).toBe('type');
  });
  it('re-encodes at lower quality until it fits, then gives up with a message', async () => {
    const big = new Uint8Array(AVATAR_MAX_BYTES + 10);
    big.set([0xff, 0xd8, 0xff]);
    saveAsync.mockResolvedValue({ uri: 'x', base64: toBase64(big) });
    const r = await cropToJpeg(photo, rect, out, AVATAR_MAX_BYTES);
    expect(saveAsync).toHaveBeenCalledTimes(3);
    expect(r).toEqual({ ok: false, problem: 'too_large', message: PHOTO_MESSAGES.tooBig });
  });
  it('crops exactly the rectangle it was given and resizes to the requested output', async () => {
    const calls: unknown[] = [];
    const m = await import('expo-image-manipulator');
    const spy = vi.spyOn(m.ImageManipulator, 'manipulate').mockImplementation((() => {
      const chain = { crop: (a: unknown) => (calls.push(['crop', a]), chain), resize: (a: unknown) => (calls.push(['resize', a]), chain), renderAsync: (...a: unknown[]) => render(...a) };
      return chain;
    }) as never);
    await cropToJpeg(photo, rect, { w: 1280, h: 720 }, 900_000);
    spy.mockRestore();
    expect(calls).toEqual([['crop', { originX: 100, originY: 0, width: 600, height: 600 }], ['resize', { width: 1280, height: 720 }]]);
  });
});

describe('checkPickedImage (type rules)', () => {
  const base = { bytes: 1000, width: 500, height: 500 };
  it('accepts the three known types by their first bytes', () => {
    expect(checkPickedImage({ ...base, head: new Uint8Array([0xff, 0xd8, 0xff]) }).ok).toBe(true);
  });
  it('refuses readable bytes that are not an image even when the file claims to be one (a spoofed type)', () => {
    const text = new TextEncoder().encode('%PDF-1.7 pretending');
    for (const m of ['image/png', 'image/jpeg', 'image/webp', null]) expect(checkPickedImage({ ...base, head: text, mimeType: m }).ok).toBe(false);
    expect(checkPickedImage({ ...base, head: new Uint8Array(), mimeType: 'image/png' }).ok).toBe(false);
  });
  it('trusts a camera format (HEIC/HEIF) or an unreadable header only through the declared type', () => {
    const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    expect(checkPickedImage({ ...base, head: heic, mimeType: 'image/heic' }).ok).toBe(true);
    expect(checkPickedImage({ ...base, head: heic, mimeType: 'image/png' }).ok).toBe(false);
    expect(checkPickedImage({ ...base, head: null, mimeType: 'image/png' }).ok).toBe(true);
  });
  it('rejects unknown bytes without a declared image type, accepts the declared formats when the bytes are unreadable', () => {
    expect(checkPickedImage({ ...base, head: null, mimeType: null }).ok).toBe(false);
    expect(checkPickedImage({ ...base, head: null, mimeType: 'application/pdf' }).ok).toBe(false);
    for (const m of ['image/heic', 'image/heif', 'image/jpeg', 'image/png', 'image/webp']) expect(checkPickedImage({ ...base, head: null, mimeType: m }).ok).toBe(true);
  });
});

describe('base64ToBytes (the same on every platform)', () => {
  it('decodes padded and unpadded input exactly', () => {
    for (const bytes of [[], [1], [1, 2], [1, 2, 3], [255, 216, 255, 224, 0, 16], Array.from({ length: 257 }, (_, i) => i % 256)]) {
      const u = new Uint8Array(bytes);
      const b64 = toBase64(u);
      expect(Array.from(base64ToBytes(b64) ?? [-1])).toEqual(bytes.length === 0 ? [-1] : bytes);
      expect(Array.from(base64ToBytes(b64.replace(/=+$/, '')) ?? [-1])).toEqual(bytes.length === 0 ? [-1] : bytes);
    }
  });
  it('accepts a data address prefix and ignores whitespace', () => {
    expect(Array.from(base64ToBytes('data:image/jpeg;base64,/9j/\n4A==') ?? [])).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });
  it('rejects malformed input', () => {
    for (const bad of ['', 'a', '!!!!', 'ab=cd', 'abc$']) expect(base64ToBytes(bad)).toBeNull();
  });
});
