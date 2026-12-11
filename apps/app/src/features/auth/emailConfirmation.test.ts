import { describe, expect, it, vi } from 'vitest';
import { CONFIRM_EXPIRED, confirmEmailToken } from './emailConfirmation';

const LINK = { tokenHash: 'a'.repeat(64), type: 'signup' as const };
const URL = 'https://project.supabase.co';
const KEY = 'sb_publishable_example';
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('confirmEmailToken', () => {
  it('posts the token to the verification endpoint with the publishable key only, and stores nothing', async () => {
    const f = reply(200, { access_token: 'secret-but-discarded' });
    expect(await confirmEmailToken(f as never, `${URL}/`, KEY, LINK)).toEqual({ ok: true });
    const [u, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(u).toBe(`${URL}/auth/v1/verify`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect((init.headers as Record<string, string>).apikey).toBe(KEY);
    expect(JSON.parse(String(init.body))).toEqual({ type: 'signup', token_hash: LINK.tokenHash });
  });
  it('an expired, reused or refused link gives the plain expired message', async () => {
    expect(await confirmEmailToken(reply(403, { error_code: 'otp_expired' }) as never, URL, KEY, LINK)).toEqual({ ok: false, message: CONFIRM_EXPIRED });
    expect(await confirmEmailToken(reply(400, {}) as never, URL, KEY, LINK)).toEqual({ ok: false, message: CONFIRM_EXPIRED });
  });
  it('a network failure says so and is not reported as an expired link', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await confirmEmailToken(f as never, URL, KEY, LINK);
    expect(r.ok).toBe(false);
    expect(r).not.toEqual({ ok: false, message: CONFIRM_EXPIRED });
  });
});
