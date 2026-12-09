import { describe, expect, it, vi } from 'vitest';
import { GOOGLE_QUERY_PARAMS, parseOAuthCallback, resumeGoogleCallback, signInWithGoogle, type AuthBrowser, type OAuthApi } from './googleAuth';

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
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: 'https://site.example/auth-callback', queryParams: { prompt: 'select_account' } } });
    expect(a.exchangeCodeForSession).not.toHaveBeenCalled();
  });
  it('native: opens the browser, exchanges the one-time code and signs in', async () => {
    const a = api();
    const b = browser({ type: 'success', url: `${REDIRECT}?code=good` });
    expect(await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b })).toEqual({ ok: true, outcome: 'signed_in' });
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } } });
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

describe('exact redirect matching and single flight (added with the OAuth review)', () => {
  const WEB = 'http://localhost:8081/auth-callback';
  it('refuses a path that only extends ours', () => {
    expect(parseOAuthCallback('tripmate://auth-callback/extra?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback('http://localhost:8081/auth-callback/../evil?code=abc', WEB)).toEqual({ kind: 'invalid' });
  });
  it('refuses another host on the same scheme', () => {
    expect(parseOAuthCallback('tripmate://evil.example/auth-callback?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseOAuthCallback('http://localhost:8082/auth-callback?code=abc', WEB)).toEqual({ kind: 'invalid' });
  });
  it('refuses a different scheme with the same path', () => {
    expect(parseOAuthCallback('http://localhost:8081/auth-callback?code=abc', REDIRECT)).toEqual({ kind: 'invalid' });
  });
  it('reads the code from the fragment too, and the web address exactly', () => {
    expect(parseOAuthCallback(`${WEB}#code=abc`, WEB)).toEqual({ kind: 'code', code: 'abc' });
  });
  it('maps user cancellation to cancelled, not to an error', async () => {
    const r = await signInWithGoogle(api(), { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: `${REDIRECT}?error=access_denied` }) });
    expect(r).toEqual({ ok: true, outcome: 'cancelled' });
  });
  it('runs one flow for concurrent calls: the code is exchanged once', async () => {
    const a = api();
    const b = browser({ type: 'success', url: `${REDIRECT}?code=one-time` });
    const [r1, r2] = await Promise.all([
      signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b }),
      signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b }),
    ]);
    expect(r1).toEqual({ ok: true, outcome: 'signed_in' });
    expect(r2).toEqual(r1);
    expect(a.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(b.open).toHaveBeenCalledTimes(1);
  });
  it('starts a new flow after the previous one has finished', async () => {
    const a = api();
    const b = browser({ type: 'success', url: `${REDIRECT}?code=first` });
    await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b });
    await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: b });
    expect(a.exchangeCodeForSession).toHaveBeenCalledTimes(2);
  });
});

describe('resumeGoogleCallback (Android ended the process while the system browser was open)', () => {
  it('exchanges the one-time code from our exact address once', async () => {
    const exchange = vi.fn(async () => ({ data: { session: { ok: true } }, error: null }));
    expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, `${REDIRECT}?code=resume-1`, REDIRECT)).toBe('signed_in');
    expect(exchange).toHaveBeenCalledTimes(1);
    // the same address seen again (a repeated link event, a re-render) never uses the code twice
    expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, `${REDIRECT}?code=resume-1`, REDIRECT)).toBe('ignored');
    expect(exchange).toHaveBeenCalledTimes(1);
  });
  it('ignores anything that is not our exact callback address, including the password-reset address', async () => {
    const exchange = vi.fn(async () => ({ data: { session: { ok: true } }, error: null }));
    for (const url of [null, undefined, '', 'tripmate://reset-password?code=abc', 'tripmate://auth-callback/extra?code=abc', 'evil://auth-callback?code=abc', REDIRECT]) {
      expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, url, REDIRECT)).toBe('ignored');
    }
    expect(exchange).not.toHaveBeenCalled();
  });
  it('reports cancellation and failure without throwing', async () => {
    const exchange = vi.fn(async () => ({ data: { session: null }, error: { message: 'bad code' } }));
    expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, `${REDIRECT}?error=access_denied`, REDIRECT)).toBe('cancelled');
    expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, `${REDIRECT}?code=resume-2`, REDIRECT)).toBe('failed');
    const boom = vi.fn(async () => {
      throw new Error('network');
    });
    expect(await resumeGoogleCallback({ exchangeCodeForSession: boom }, `${REDIRECT}?code=resume-3`, REDIRECT)).toBe('failed');
  });
  it('does nothing while a button flow is running (that flow does the exchange itself)', async () => {
    let release: (v: unknown) => void = () => {};
    const slowBrowser: AuthBrowser = { open: vi.fn(() => new Promise<never>((resolve) => (release = resolve as (v: unknown) => void))) };
    const exchange = vi.fn(async () => ({ data: { session: { ok: true } }, error: null }));
    const running = signInWithGoogle(api(), { platform: 'native', redirectTo: REDIRECT, browser: slowBrowser });
    expect(await resumeGoogleCallback({ exchangeCodeForSession: exchange }, `${REDIRECT}?code=during-flow`, REDIRECT)).toBe('ignored');
    expect(exchange).not.toHaveBeenCalled();
    release({ type: 'cancel' });
    await running;
  });
});

describe('Google account chooser (prompt=select_account)', () => {
  it('asks Google to show its account chooser on the website, keeping the redirect and no native flag', async () => {
    const a = api();
    await signInWithGoogle(a, { platform: 'web', redirectTo: 'http://localhost:8081/auth-callback' });
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: 'http://localhost:8081/auth-callback', queryParams: { prompt: 'select_account' } } });
  });
  it('asks the same on the phone, keeping skipBrowserRedirect and the exact redirect', async () => {
    const a = api();
    await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'cancel' }) });
    expect(a.calls[0]).toEqual({ provider: 'google', options: { redirectTo: REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } } });
  });
  it('never forces a password prompt or signs anyone out of Google', () => {
    expect(GOOGLE_QUERY_PARAMS).toEqual({ prompt: 'select_account' }); // not login, consent or select_account+consent
  });
  it('does not weaken the callback check: a code from another address is still refused', async () => {
    const a = api();
    const r = await signInWithGoogle(a, { platform: 'native', redirectTo: REDIRECT, browser: browser({ type: 'success', url: 'tripmate://evil/auth-callback?code=abc' }) });
    expect(r.ok).toBe(false);
    expect(a.exchangeCodeForSession).not.toHaveBeenCalled();
  });
});
