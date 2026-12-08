import { describe, expect, it } from 'vitest';
import { AVATAR_INPUT_MAX_BYTES, AVATAR_PATH_PATTERN, avatarFailureMessage, avatarObjectPath, checkPickedImage, sniffImageType } from './avatarService';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0]);
const U = '11111111-2222-4333-8444-555555555555';
const N = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('photo type is decided by the real bytes, not the file name', () => {
  it('knows JPEG, PNG and WebP', () => {
    expect(sniffImageType(jpeg)).toBe('jpeg');
    expect(sniffImageType(png)).toBe('png');
    expect(sniffImageType(webp)).toBe('webp');
  });
  it('refuses anything else, including a program renamed to .jpg', () => {
    expect(sniffImageType(exe)).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe('friendly checks on a picked photo', () => {
  const base = { bytes: 200_000, width: 1200, height: 900, head: jpeg };
  it('accepts a normal photo', () => expect(checkPickedImage(base)).toEqual({ ok: true }));
  it('refuses a wrong type, an oversized file, a tiny image and an unreadable one with a plain sentence', () => {
    expect(checkPickedImage({ ...base, head: exe })).toMatchObject({ ok: false, problem: 'type' });
    expect(checkPickedImage({ ...base, bytes: AVATAR_INPUT_MAX_BYTES + 1 })).toMatchObject({ ok: false, problem: 'too_large' });
    expect(checkPickedImage({ ...base, width: 40, height: 900 })).toMatchObject({ ok: false, problem: 'too_small' });
    expect(checkPickedImage({ ...base, width: null })).toMatchObject({ ok: false, problem: 'unreadable' });
  });
});

describe('the storage path', () => {
  it('is the owner\'s own folder and a unique name, in the shape the database accepts', () => {
    const p = avatarObjectPath(U.toUpperCase(), N);
    expect(p).toBe(`${U}/${N}.jpg`);
    expect(AVATAR_PATH_PATTERN.test(p)).toBe(true);
  });
  it('refuses a path that could point anywhere else', () => {
    expect(() => avatarObjectPath('../other', N)).toThrow();
    expect(() => avatarObjectPath(U, '../x')).toThrow();
    expect(AVATAR_PATH_PATTERN.test(`${U}/../${N}.jpg`)).toBe(false);
    expect(AVATAR_PATH_PATTERN.test(`${U}/${N}.png`)).toBe(false);
  });
  it('failure messages never include a path, a link or a token', () => {
    for (const k of ['upload', 'remove', 'read', 'network'] as const) expect(avatarFailureMessage(k)).not.toMatch(/https?:|\/|token|key/i);
  });
});
