import { describe, expect, it } from 'vitest';
import { LIMITS, checkJpeg } from '../functions/validate-upload/jpegCheck';
import { handleUpload, safeEqual, type HandlerDeps } from '../functions/validate-upload/handler';

/** Synthetic JPEG bytes; no real photograph is used. */
const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const jfif = seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const sof = (w: number, h: number, marker = 0xc0, precision = 8, comps = 3) => seg(marker, [precision, h >> 8, h & 255, w >> 8, w & 255, comps, ...Array.from({ length: comps * 3 }, (_, i) => (i % 3 === 0 ? i / 3 + 1 : 0x11))]);
const sos = [0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0, 0x12, 0x34, 0x56, 0x78, 0x9a];
const jpeg = (...parts: number[][]) => new Uint8Array([0xff, 0xd8, ...parts.flat(), ...sos, 0xff, 0xd9]);
/** An Exif segment whose first directory has the given tags (little-endian). */
const exif = (tags: number[]) => seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0, tags.length & 255, 0, ...tags.flatMap((t) => [t & 255, t >> 8, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0]), 0, 0, 0, 0]);
const L = LIMITS.avatars!;
const C = LIMITS['trip-covers']!;

describe('checkJpeg (the bytes, not the claim)', () => {
  it('accepts a complete, plain JPEG of the expected size', () => {
    expect(checkJpeg(jpeg(jfif, sof(256, 256)), L)).toEqual({ ok: true, width: 256, height: 256 });
    expect(checkJpeg(jpeg(jfif, sof(1280, 720, 0xc2)), C)).toEqual({ ok: true, width: 1280, height: 720 }); // progressive
    expect(checkJpeg(jpeg(jfif, sof(64, 64, 0xc0, 8, 1)), L).ok).toBe(true); // greyscale
  });
  it('accepts Exif without a location', () => {
    expect(checkJpeg(jpeg(jfif, exif([0x0112]), sof(512, 512)), L).ok).toBe(true);
  });
  it('rejects GPS location in Exif, and in XMP', () => {
    expect(checkJpeg(jpeg(jfif, exif([0x0112, 0x8825]), sof(256, 256)), L)).toEqual({ ok: false, reason: 'location_data' });
    const xmp = seg(0xe1, [...new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<exif:GPSLatitude>51.5</exif:GPSLatitude>')]);
    expect(checkJpeg(jpeg(jfif, xmp, sof(256, 256)), L)).toEqual({ ok: false, reason: 'location_data' });
  });
  it('rejects anything that is not a JPEG', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    for (const b of [png, html, new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), new Uint8Array([]), new Uint8Array([0xff, 0xd8])]) expect(checkJpeg(b, L).ok).toBe(false);
  });
  it('rejects truncated or incomplete data', () => {
    const whole = jpeg(jfif, sof(256, 256));
    expect(checkJpeg(whole.slice(0, whole.length - 2), L)).toEqual({ ok: false, reason: 'truncated' });
    // a header that claims more bytes than the file holds
    expect(checkJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0xff, 0xd9]), L)).toEqual({ ok: false, reason: 'truncated' });
    // no scan: the picture data is missing
    expect(checkJpeg(new Uint8Array([0xff, 0xd8, ...sof(256, 256), 0xff, 0xd9]), L)).toEqual({ ok: false, reason: 'no_scan' });
  });
  it('rejects a missing, duplicated, or malformed frame header and an impossible precision', () => {
    expect(checkJpeg(new Uint8Array([0xff, 0xd8, ...jfif, ...sos, 0xff, 0xd9]), L)).toEqual({ ok: false, reason: 'no_frame' });
    expect(checkJpeg(jpeg(jfif, sof(256, 256), sof(256, 256)), L)).toEqual({ ok: false, reason: 'bad_frame' });
    expect(checkJpeg(jpeg(jfif, sof(256, 256, 0xc0, 12)), L)).toEqual({ ok: false, reason: 'bad_frame' }); // 12-bit precision
    expect(checkJpeg(jpeg(jfif, sof(256, 256, 0xc0, 8, 4)), L)).toEqual({ ok: false, reason: 'bad_frame' }); // four components
    expect(checkJpeg(jpeg(jfif, sof(0, 0)), L)).toEqual({ ok: false, reason: 'bad_frame' });
  });
  it('rejects oversized dimensions and oversized files (decompression abuse, storage abuse)', () => {
    expect(checkJpeg(jpeg(jfif, sof(1025, 256)), L)).toEqual({ ok: false, reason: 'too_large_dimensions' });
    expect(checkJpeg(jpeg(jfif, sof(65535, 65535)), C)).toEqual({ ok: false, reason: 'too_large_dimensions' });
    expect(checkJpeg(new Uint8Array(L.maxBytes + 1), L)).toEqual({ ok: false, reason: 'too_large' });
  });
  it('never reads outside the buffer on garbage', () => {
    for (let n = 0; n < 300; n++) {
      const b = new Uint8Array(40 + (n % 40)).map((_, i) => (i < 3 ? [0xff, 0xd8, 0xff][i]! : (n * 31 + i * 17) & 255));
      expect(() => checkJpeg(b, L)).not.toThrow();
    }
  });
});

// ---- the handler: every path, with fake Storage and fake tables

const AV = '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.jpg';
const SECRET = 'a-long-random-webhook-secret-value';
const event = (over: Record<string, unknown> = {}) => ({ type: 'INSERT', table: 'objects', schema: 'storage', record: { bucket_id: 'avatars', name: AV }, ...over });
const req = (body: unknown, headers: Record<string, string> = { 'x-webhook-secret': SECRET }, method = 'POST') =>
  new Request('https://x.functions.supabase.co/validate-upload', { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined });

function world(opts: { bytes?: Uint8Array | null; downloadError?: { message: string; statusCode?: string }; removeError?: boolean; pointerError?: boolean; pointerCount?: number } = {}) {
  const log: Record<string, unknown>[] = [];
  const state = {
    files: new Map<string, Uint8Array>(),
    pointers: { avatars: new Map<string, string>(), covers: new Map<string, string>() },
    removed: [] as string[],
    clears: [] as string[],
  };
  if (opts.bytes !== null) state.files.set(AV, opts.bytes ?? jpeg(jfif, sof(256, 256)));
  const deps: HandlerDeps = {
    secret: SECRET,
    log: (e) => log.push(e),
    storage: {
      download: async (_b, name) => {
        if (opts.downloadError) return { data: null, error: opts.downloadError };
        const f = state.files.get(name);
        if (!f) return { data: null, error: { message: 'Object not found', statusCode: '404' } };
        return { data: new Blob([f as BlobPart]), error: null };
      },
      remove: async (_b, names) => {
        if (opts.removeError) return { error: { message: 'storage unavailable' } };
        for (const n of names) {
          state.files.delete(n);
          state.removed.push(n);
        }
        return { error: null };
      },
    },
    pointers: {
      clearAvatarIf: async (name) => {
        if (opts.pointerError) return { count: 0, error: { message: 'db unavailable' } };
        const hit = [...state.pointers.avatars.entries()].filter(([, v]) => v === name);
        for (const [k] of hit) state.pointers.avatars.set(k, '');
        state.clears.push(name);
        return { count: opts.pointerCount ?? hit.length, error: null };
      },
      clearCoverIf: async () => ({ count: 0, error: null }),
    },
  };
  return { deps, state, log };
}

describe('handleUpload: authorization and shape (before anything is read or changed)', () => {
  it('refuses a wrong, missing or short secret, and any other method', async () => {
    const w = world();
    expect((await handleUpload(req(event(), { 'x-webhook-secret': 'wrong' }), w.deps)).status).toBe(401);
    expect((await handleUpload(req(event(), {}), w.deps)).status).toBe(401);
    expect((await handleUpload(req(event(), { 'x-webhook-secret': SECRET }, 'GET'), w.deps)).status).toBe(405);
    expect(w.state.removed).toEqual([]);
    expect(w.state.files.has(AV)).toBe(true);
  });
  it('an unset or too-short server secret refuses every request', async () => {
    const w = world();
    w.deps.secret = undefined;
    expect((await handleUpload(req(event()), w.deps)).status).toBe(401);
    w.deps.secret = 'short';
    expect((await handleUpload(req(event(), { 'x-webhook-secret': 'short' }), w.deps)).status).toBe(401);
  });
  it('compares secrets in constant time (no early exit on the first wrong character)', () => {
    expect(safeEqual(SECRET, SECRET)).toBe(true);
    expect(safeEqual(SECRET, SECRET.slice(0, -1) + 'x')).toBe(false);
    expect(safeEqual(SECRET, SECRET + 'x')).toBe(false);
  });
  it('ignores other events, tables and buckets (200, nothing done) and refuses a malformed body or path (400)', async () => {
    const w = world();
    expect(await (await handleUpload(req(event({ type: 'DELETE' })), w.deps)).json()).toEqual({ result: 'ignored' });
    expect(await (await handleUpload(req(event({ table: 'profiles' })), w.deps)).json()).toEqual({ result: 'ignored' });
    expect(await (await handleUpload(req(event({ record: { bucket_id: 'public-photos', name: AV } })), w.deps)).json()).toEqual({ result: 'ignored' });
    expect((await handleUpload(req(event({ record: { bucket_id: 'avatars', name: '../etc/passwd' } })), w.deps)).status).toBe(400);
    expect((await handleUpload(req(event({ record: { bucket_id: 'avatars', name: AV.replace('.jpg', '.png') } })), w.deps)).status).toBe(400);
    const badJson = new Request('https://x', { method: 'POST', headers: { 'x-webhook-secret': SECRET }, body: '{nope' });
    expect((await handleUpload(badJson, w.deps)).status).toBe(400);
    expect(w.state.removed).toEqual([]);
  });
});

describe('handleUpload: valid, invalid, repeated and replaced files', () => {
  it('a valid upload is left alone and answers ok', async () => {
    const w = world();
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'ok' });
    expect(w.state.removed).toEqual([]);
    expect(w.state.files.has(AV)).toBe(true);
  });
  it('an invalid upload is cleared from the pointer and removed, and answers rejected with a reason', async () => {
    const w = world({ bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) });
    w.state.pointers.avatars.set('u1', AV);
    const r = await handleUpload(req(event()), w.deps);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ result: 'rejected', reason: 'not_jpeg' });
    expect(w.state.removed).toEqual([AV]);
    expect(w.state.pointers.avatars.get('u1')).toBe('');
  });
  it('a GPS-tagged JPEG is rejected', async () => {
    const w = world({ bytes: jpeg(jfif, exif([0x8825]), sof(256, 256)) });
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'rejected', reason: 'location_data' });
  });
  it('a repeated event for a file already removed is a harmless no-op', async () => {
    const w = world({ bytes: null });
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'already_gone' });
    expect(w.state.removed).toEqual([]);
    expect(w.state.clears).toEqual([]);
  });
  it('a delayed or repeated event for an OLD photo cannot touch the newer replacement', async () => {
    const OLD = '11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333.jpg';
    const NEW = '11111111-1111-4111-8111-111111111111/44444444-4444-4444-8444-444444444444.jpg';
    const w = world({ bytes: new Uint8Array([0, 1, 2]) });
    w.state.files.set(OLD, new Uint8Array([0, 1, 2])); // invalid, long since replaced
    w.state.files.set(NEW, jpeg(jfif, sof(256, 256))); // the valid replacement
    w.state.pointers.avatars.set('u1', NEW);
    await handleUpload(req(event({ record: { bucket_id: 'avatars', name: OLD } })), w.deps);
    expect(w.state.pointers.avatars.get('u1')).toBe(NEW); // the pointer still names the replacement
    expect(w.state.files.has(NEW)).toBe(true); // and the replacement is still there
    expect(w.state.removed).toEqual([OLD]); // only the exact old object was removed
  });
  it('an event for a valid file that was replaced in the meantime changes nothing', async () => {
    const w = world();
    w.state.pointers.avatars.set('u1', 'some-other-file');
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'ok' });
    expect(w.state.pointers.avatars.get('u1')).toBe('some-other-file');
  });
});

describe('handleUpload: failures are never reported as success', () => {
  it('a Storage read failure (not "not found") answers 500 so the event is retried', async () => {
    const w = world({ downloadError: { message: 'upstream timeout', statusCode: '503' } });
    expect((await handleUpload(req(event()), w.deps)).status).toBe(500);
    expect(w.state.removed).toEqual([]);
  });
  it('a failed pointer update answers 500 and removes nothing (the retry does the work)', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]), pointerError: true });
    expect((await handleUpload(req(event()), w.deps)).status).toBe(500);
    expect(w.state.removed).toEqual([]);
    expect(w.state.files.has(AV)).toBe(true);
  });
  it('a failed removal answers 500, never "rejected"', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]), removeError: true });
    const r = await handleUpload(req(event()), w.deps);
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain('rejected');
    expect(w.state.files.has(AV)).toBe(true);
  });
  it('a retry after a failed removal completes the cleanup', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]), removeError: true });
    expect((await handleUpload(req(event()), w.deps)).status).toBe(500);
    w.deps.storage.remove = async (_b, names) => {
      for (const n of names) {
        w.state.files.delete(n);
        w.state.removed.push(n);
      }
      return { error: null };
    };
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'rejected', reason: 'not_jpeg' });
    expect(w.state.files.has(AV)).toBe(false);
  });
  it('logs carry no user id, no file name and no token', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]) });
    await handleUpload(req(event()), w.deps);
    expect(JSON.stringify(w.log)).not.toContain(AV);
    expect(JSON.stringify(w.log)).not.toContain(SECRET);
  });
});

describe('handleUpload: observe mode', () => {
  it('logs a would-be rejection and changes nothing', async () => {
    const w = world({ bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) });
    w.state.pointers.avatars.set('u1', AV);
    w.deps.enforce = false;
    const r = await handleUpload(req(event()), w.deps);
    expect(await r.json()).toEqual({ result: 'observed', reason: 'not_jpeg' });
    expect(w.state.removed).toEqual([]);
    expect(w.state.pointers.avatars.get('u1')).toBe(AV);
    expect(w.log.some((e) => e.event === 'upload_would_reject')).toBe(true);
  });
});

// ---- retries: transient failures are retried within a bound; persistent ones are reported; nothing waits in tests

const FAST = { attempts: 3, baseMs: 200, budgetMs: 2500 };
/** A clock that advances only when the handler sleeps, so the budget is exercised without real waiting. */
function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return { sleeps, env: { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; } } };
}

describe('handleUpload: bounded retries', () => {
  it('a temporary Storage read failure is retried and then succeeds', async () => {
    const w = world({ bytes: jpeg(jfif, sof(256, 256)) });
    let calls = 0;
    const real = w.deps.storage.download;
    w.deps.storage.download = async (b, n) => (++calls < 3 ? { data: null, error: { message: 'upstream timeout', statusCode: '503' } } : real(b, n));
    const c = clock();
    w.deps.retry = FAST;
    w.deps.retryEnv = c.env;
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'ok' });
    expect(calls).toBe(3);
    expect(c.sleeps).toEqual([200, 400]); // exponential backoff
  });
  it('a persistent failure is retried up to the limit, then answers 500 and logs it as persistent', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]) });
    let calls = 0;
    w.deps.storage.download = async () => (++calls, { data: null, error: { message: 'connection reset', statusCode: '502' } });
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    expect((await handleUpload(req(event()), w.deps)).status).toBe(500);
    expect(calls).toBe(3);
    expect(w.log.find((e) => e.event === 'upload_check_failed')).toMatchObject({ stage: 'download', attempts: 3, persistent: true });
    expect(w.state.removed).toEqual([]);
  });
  it('the total wait never exceeds the budget, however many attempts are allowed', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]) });
    w.deps.storage.download = async () => ({ data: null, error: { message: 'timeout', statusCode: '504' } });
    const c = clock();
    w.deps.retry = { attempts: 10, baseMs: 500, budgetMs: 1200 };
    w.deps.retryEnv = c.env;
    await handleUpload(req(event()), w.deps);
    expect(c.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1200);
  });
  it('a missing file, a refusal and a bad request are never retried', async () => {
    const w = world({ bytes: null });
    let calls = 0;
    w.deps.storage.download = async () => (++calls, { data: null, error: { message: 'Object not found', statusCode: '404' } });
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'already_gone' });
    expect(calls).toBe(1);
    const w2 = world({ bytes: new Uint8Array([0, 0]) });
    let c2 = 0;
    w2.deps.storage.download = async () => (++c2, { data: null, error: { message: 'Forbidden', statusCode: '403' } });
    w2.deps.retry = FAST;
    w2.deps.retryEnv = clock().env;
    expect((await handleUpload(req(event()), w2.deps)).status).toBe(500);
    expect(c2).toBe(1);
  });
  it('a temporary pointer-update failure is retried, and the pointer ends cleared exactly once', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]) });
    w.state.pointers.avatars.set('u1', AV);
    let calls = 0;
    const real = w.deps.pointers.clearAvatarIf;
    w.deps.pointers.clearAvatarIf = async (n) => (++calls < 2 ? { count: 0, error: { message: 'database timeout', statusCode: '504' } } : real(n));
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'rejected', reason: 'not_jpeg' });
    expect(calls).toBe(2);
    expect(w.state.pointers.avatars.get('u1')).toBe('');
    expect(w.state.removed).toEqual([AV]);
  });
  it('a removal that succeeded before its answer was lost is not a failure on retry', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]) });
    let calls = 0;
    w.deps.storage.remove = async (_b, names) => {
      calls += 1;
      for (const n of names) w.state.files.delete(n);
      if (calls === 1) return { error: { message: 'timeout while waiting for response', statusCode: '504' } };
      return { error: { message: 'Object not found', statusCode: '404' } };
    };
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    expect(await (await handleUpload(req(event()), w.deps)).json()).toEqual({ result: 'rejected', reason: 'not_jpeg' });
    expect(calls).toBe(2);
    expect(w.state.files.has(AV)).toBe(false);
  });
  it('an exhausted removal answers 500 with the persistent flag, and the retry later completes it', async () => {
    const w = world({ bytes: new Uint8Array([0, 0]), removeError: true });
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    expect((await handleUpload(req(event()), w.deps)).status).toBe(500);
    expect(w.log.find((e) => e.event === 'upload_check_failed' && e.stage === 'remove')).toMatchObject({ persistent: true, attempts: 3 });
    const w2 = world({ bytes: new Uint8Array([0, 0]) });
    w2.deps.retry = FAST;
    w2.deps.retryEnv = clock().env;
    expect(await (await handleUpload(req(event()), w2.deps)).json()).toEqual({ result: 'rejected', reason: 'not_jpeg' });
  });
  it('retries never touch a newer replacement photo', async () => {
    const OLD = '11111111-1111-4111-8111-111111111111/33333333-3333-4333-8333-333333333333.jpg';
    const NEW = '11111111-1111-4111-8111-111111111111/44444444-4444-4444-8444-444444444444.jpg';
    const w = world({ bytes: new Uint8Array([0, 1]) });
    w.state.files.set(OLD, new Uint8Array([0, 1]));
    w.state.files.set(NEW, jpeg(jfif, sof(256, 256)));
    w.state.pointers.avatars.set('u1', NEW);
    let calls = 0;
    const real = w.deps.pointers.clearAvatarIf;
    w.deps.pointers.clearAvatarIf = async (n) => (++calls < 2 ? { count: 0, error: { message: 'timeout', statusCode: '504' } } : real(n));
    w.deps.retry = FAST;
    w.deps.retryEnv = clock().env;
    await handleUpload(req(event({ record: { bucket_id: 'avatars', name: OLD } })), w.deps);
    expect(w.state.pointers.avatars.get('u1')).toBe(NEW);
    expect(w.state.files.has(NEW)).toBe(true);
    expect(w.state.removed).toEqual([OLD]);
  });
});
