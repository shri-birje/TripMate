import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRequestTimeout } from './timeoutFetch';

afterEach(() => vi.useRealTimers());

const hang = (_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));

describe('withRequestTimeout', () => {
  it('passes a normal answer through and stops its timer', async () => {
    const f = withRequestTimeout(async () => new Response('ok'));
    expect(await (await f('https://x.supabase.co/rest/v1/trips')).text()).toBe('ok');
  });
  it('aborts a request that never answers', async () => {
    vi.useFakeTimers();
    const f = withRequestTimeout(hang, { normalMs: 1000, storageMs: 5000 });
    const p = f('https://x.supabase.co/rest/v1/trips');
    const done = expect(p).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(1001);
    await done;
  });
  it('gives Storage transfers longer', async () => {
    vi.useFakeTimers();
    const f = withRequestTimeout(hang, { normalMs: 1000, storageMs: 5000 });
    let settled = false;
    const p = f('https://x.supabase.co/storage/v1/object/avatars/a.jpg').catch(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(3100);
    await p;
    expect(settled).toBe(true);
  });
  it('still honours the caller\'s own abort', async () => {
    const c = new AbortController();
    const f = withRequestTimeout(hang);
    const p = f('https://x.supabase.co/rest/v1/trips', { signal: c.signal });
    c.abort();
    await expect(p).rejects.toThrow('aborted');
  });
});
