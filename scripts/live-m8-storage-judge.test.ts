import { describe, expect, it } from 'vitest';
import { TINY_JPEG_BASE64, expiryVerdict, oversizedJpeg, ownPath, sharedTripVerdict, wasRefused } from './live-m8-storage-judge';

describe('storage check helpers', () => {
  it('requires exactly one shared trip for the peer and none for the stranger', () => {
    expect(sharedTripVerdict(['t1', 't2'], ['t2', 't9'], ['t7'])).toBeNull();
    expect(sharedTripVerdict(['t1', 't2'], ['t1', 't2'], [])).toMatch(/EXACTLY one trip \(they share 2\)/);
    expect(sharedTripVerdict(['t1'], ['t9'], [])).toMatch(/share 0/);
    expect(sharedTripVerdict(['t1'], ['t1'], ['t1'])).toMatch(/stranger/);
    expect(sharedTripVerdict([], ['t1'], [])).toMatch(/no trip/);
  });
  it('treats a returned error, or an empty "removed" list, as a refusal; a real removal is not', () => {
    expect(wasRefused({ error: { message: 'denied' } })).toBe(true);
    expect(wasRefused({ error: null, data: [] }, 'remove')).toBe(true);
    expect(wasRefused({ error: null, data: [{ name: 'x' }] }, 'remove')).toBe(false);
    expect(wasRefused({ error: null, data: { path: 'x' } })).toBe(false);
  });
  it('expiry: 200 before and a 4xx after; a still-working link after expiry is a failure', () => {
    expect(expiryVerdict(200, 400)).toEqual({ workedBefore: true, deadAfter: true });
    expect(expiryVerdict(200, 200)).toEqual({ workedBefore: true, deadAfter: false });
    expect(expiryVerdict(403, 403)).toEqual({ workedBefore: false, deadAfter: true });
    expect(expiryVerdict(200, 500).deadAfter).toBe(false);
  });
  it('fixtures: a tiny JPEG decodes with the JPEG signature, the oversized body exceeds 512 KB, paths are <user>/<uuid>.jpg', () => {
    const b = Buffer.from(TINY_JPEG_BASE64, 'base64');
    expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
    expect(b.length).toBeLessThan(1024);
    expect(oversizedJpeg().length).toBeGreaterThan(512 * 1024);
    expect(ownPath('u1', 'id')).toBe('u1/id.jpg');
  });
});
