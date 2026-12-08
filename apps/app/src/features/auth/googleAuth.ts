import { friendlyAuthError, type AuthErrorLike } from './authErrors';
import type { AuthResult } from './authService';

/**
 * Continue with Google, through Supabase Auth only (no Google secret, no Google SDK, no custom account linking in the app).
 *
 *   Web      signInWithOAuth sends the browser to Google; Supabase returns to the site with a one-time `?code=` and the client (PKCE,
 *            detectSessionInUrl) exchanges it. Nothing else to do here: the page is left behind, so the outcome is `redirecting`.
 *   Native   signInWithOAuth(skipBrowserRedirect) gives a URL; the system browser (Chrome Custom Tab / ASWebAuthenticationSession) opens it and
 *            returns to the app's own address; we accept ONLY an address that starts with the redirect we asked for, read the one-time code,
 *            and exchange it (PKCE) for a session. The code is single-use and useless without the verifier kept on this device.
 *
 * Whether two sign-ins are the SAME person is decided by Supabase Auth (identity linking by verified email), never by this app.
 * The code, tokens and the OAuth URL are never logged. Scopes are Supabase's defaults for Google (openid, email, profile).
 */
export interface OAuthApi {
  signInWithOAuth(args: {
    provider: 'google';
    options: { redirectTo: string; skipBrowserRedirect?: boolean };
  }): PromiseLike<{ data: { url: string | null }; error: AuthErrorLike | null }>;
  exchangeCodeForSession(code: string): PromiseLike<{ data: { session: unknown | null }; error: AuthErrorLike | null }>;
}

export type BrowserResult = { type: 'success'; url: string } | { type: 'cancel' | 'dismiss' | 'locked' };

/** The system browser, injected so the flow is testable and so a build without the browser module degrades cleanly. */
export interface AuthBrowser {
  open(url: string, redirectTo: string): Promise<BrowserResult>;
}

export type GoogleOutcome = 'signed_in' | 'redirecting' | 'cancelled';

export type CallbackParse = { kind: 'code'; code: string } | { kind: 'error'; message: string } | { kind: 'invalid' };

interface AddressParts {
  scheme: string;
  host: string;
  path: string;
  query: string;
  fragment: string;
}

const ADDRESS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i;

/** Splits an address into the parts that must match exactly. Returns null for anything that is not `scheme://host/path...`. */
function splitAddress(value: string): AddressParts | null {
  const m = ADDRESS.exec(value);
  if (!m) return null;
  return {
    scheme: (m[1] ?? '').toLowerCase(),
    host: (m[2] ?? '').toLowerCase(),
    path: m[3] ?? '',
    query: m[4] ?? '',
    fragment: m[5] ?? '',
  };
}

/**
 * Reads the result of the browser trip. The returned address must match the requested redirect EXACTLY in scheme, host and path
 * (so `tripmate://auth-callbackEVIL`, `tripmate://auth-callback/extra` and `tripmate://other-host/auth-callback` are all refused).
 * Query and fragment may carry the one-time code or an error.
 */
export function parseOAuthCallback(returned: string, redirectTo: string): CallbackParse {
  const expected = splitAddress(redirectTo);
  const got = splitAddress(returned);
  if (!expected || !got) return { kind: 'invalid' };
  if (got.scheme !== expected.scheme || got.host !== expected.host || got.path !== expected.path) return { kind: 'invalid' };
  const params = new URLSearchParams([got.query, got.fragment].filter(Boolean).join('&'));
  const error = params.get('error') ?? params.get('error_code');
  if (error) return { kind: 'error', message: error === 'access_denied' ? 'cancelled' : (params.get('error_description') ?? error) };
  const code = params.get('code');
  if (!code || code.length > 512 || !/^[A-Za-z0-9._~-]+$/.test(code)) return { kind: 'invalid' };
  return { kind: 'code', code };
}

const FAILED = 'Google sign-in did not finish. Please try again.';
const UNAVAILABLE = 'Google sign-in is not available in this version of the app. Use email and password, or the website.';

/** One Google flow at a time: a second tap, or a repeated callback, shares the running flow instead of exchanging the code twice. */
let inFlight: Promise<AuthResult<GoogleOutcome>> | null = null;

export function signInWithGoogle(
  api: OAuthApi,
  opts: { platform: 'web' | 'native'; redirectTo: string; browser?: AuthBrowser | null },
): Promise<AuthResult<GoogleOutcome>> {
  if (inFlight) return inFlight;
  inFlight = runGoogleFlow(api, opts).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runGoogleFlow(
  api: OAuthApi,
  opts: { platform: 'web' | 'native'; redirectTo: string; browser?: AuthBrowser | null },
): Promise<AuthResult<GoogleOutcome>> {
  try {
    const native = opts.platform === 'native';
    if (native && !opts.browser) return { ok: false, message: UNAVAILABLE };
    const { data, error } = await api.signInWithOAuth({ provider: 'google', options: { redirectTo: opts.redirectTo, ...(native ? { skipBrowserRedirect: true } : {}) } });
    if (error) return { ok: false, message: friendlyAuthError(error) };
    if (!native) return { ok: true, outcome: 'redirecting' };
    if (!data.url) return { ok: false, message: FAILED };

    const result = await opts.browser!.open(data.url, opts.redirectTo);
    if (result.type !== 'success') return { ok: true, outcome: 'cancelled' };
    const parsed = parseOAuthCallback(result.url, opts.redirectTo);
    if (parsed.kind === 'error') return parsed.message === 'cancelled' ? { ok: true, outcome: 'cancelled' } : { ok: false, message: FAILED };
    if (parsed.kind === 'invalid') return { ok: false, message: FAILED };
    const exchanged = await api.exchangeCodeForSession(parsed.code);
    if (exchanged.error) return { ok: false, message: friendlyAuthError(exchanged.error) };
    if (!exchanged.data.session) return { ok: false, message: FAILED };
    return { ok: true, outcome: 'signed_in' };
  } catch (e) {
    const err = e as AuthErrorLike;
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}
