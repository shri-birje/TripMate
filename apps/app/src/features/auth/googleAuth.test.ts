import { describe, expect, it, vi } from 'vitest';
import { parseOAuthCallback, signInWithGoogle, type AuthBrowser, type OAuthApi } from './googleAuth';

const REDIRECT = 'tripmate://auth-callback';

function api(over: Partial<OAuthApi> = {}): OAuthApi & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    signInWithOAuth: vi.fn(async (a) => {
      calls.push(a);
      return { data: { url: 'https://accounts.example/consent?x=1' }, error: null };
    }),
    exchangeCodeForSession: vi.fn(async () => ({ data: { session: { ok: true } }, error: null })),
    ...over,
  };
}
const browser = (r: Awaited<ReturnType<AuthBrowser['open']>>): AuthBrowser => ({ open: vi.fn(async () => r) });

describe('parseOAuthCallback only trusts our own address', () => {
  it('reads a code from the query', () => expect(parseOAuthCallback(`${REDIRECT}?code=abc-123`, REDIRECT)).toEqual({ kind: 'code', code: 'abc-123' }));
  it('rejects a different scheme, host or a look-alike suffix', () => {
    expect(parseOAuthCallback('evil://auth-callback?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback('tripmate://auth-callbackEVIL?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback('https://tripmate.example/auth-callback?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
  });
  it('rejects a missing, oversized or odd-looking code', () => {
    expect(parseOAuthCallback(REDIRECT, REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback(`${REDIRECT}?code=${'a'.repeat(600)}`, REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback(`${REDIRECT}?code=a b<script>`, REDIRECT)).toEqual({ kind: 'invalid' });
  });
  it('reports an error; access_denied means the person said no', () => {
    expect(parseOAuthCallback(`${REDIRECT}?error=access_denied`, REDIRECT)).toEqual({ kind: 'error', message: 'cancelled' });
    expect(parseOAuthCallback(`${REDIRECT}#error=server_error&error_description=boom`, REDIRECT)).toEqual({ kind: 'error', message: 'boom' });
  });
});

describe('signInWithGoogle', () => {
  it('web: asks Supabase to redirect, no browser module needed', async () => {
    const a = api();
    const r = await signInWithGoogle(a, { platform: 'web', redirectTo: 'https://site.example/auth-callback' });
    expect(r).toEqual({ ok: true, outcome: 'redirecting' });
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: 'https://site.example/auth-callback' } });
    expect(a.exchangeCodeForSession).not.toHaveBeenCalled();
  });
  it('native: opens the browser, exchanges the one-time code and signs in', async () => {
    const a = api();
    const b = browser({ type: 'success', url: `${REDIRECT}?code=good` });
    expect(await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b })).toEqual({ ok: true, outcome: 'signed_in' });
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: REDIRECT, skipBrowserRedirect: true } });
    expect(a.exchangeCodeForSession).toHaveBeenCalledWith('good');
  });
  it('native: closing the browser is a quiet cancel, not an error', async () => {
    for (const type of ['cancel', 'dismiss', 'locked'] as const) {
      expect(await signInWithGoogle(api(), { platform: 'native', redirectTo: REDIRECT, browser: browser({ type }) })).toEqual({ ok: true, outcome: 'cancelled' });
    }
  });
  it('native: choosing "no" at Google is a cancel', async () => {
    expect(await signInWithGoogle(api(), { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: `${REDIRECT}?error=access_denied` }) })).toEqual({ ok: true, outcome: 'cancelled' });
  });
  it('native: a return to the wrong address never reaches the exchange', async () => {
    const a = api();
    const r = await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: 'evil://x?code=stolen' }) });
    expect(r.ok).toBe(false);
    expect(a.exchangeCodeForSession).not.toHaveBeenCalled();
  });
  it('native: a failed exchange, or an exchange with no session, is a friendly failure', async () => {
    const bad = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: { name: 'AuthApiError', message: 'bad', status: 400 } })) });
    expect((await signInWithGoogle(bad, { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: `${REDIRECT}?code=c` }) })).ok).toBe(false);
    const none = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: null })) });
    expect((await signInWithGoogle(none, { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: `${REDIRECT}?code=c` }) })).ok).toBe(false);
  });
  it('native without the browser module says it is unavailable and starts nothing', async () => {
    const a = api();
    const r = await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: null });
    expect(r).toMatchObject({ ok: false });
    expect(a.signInWithOAuth).not.toHaveBeenCalled();
  });
  it('a network failure becomes a friendly message and never throws', async () => {
    const a = api({ signInWithOAuth: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
    const r = await signInWithGoogle(a, { platform: 'web', redirectTo: 'https://site.example/auth-callback' });
    expect(r.ok).toBe(false);
  });
});
