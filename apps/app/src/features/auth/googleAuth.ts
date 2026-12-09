import { friendlyAuthError, type AuthErrorLike } from './authErrors';
import type { AuthResult } from './authService';
import { addressParams, sameDestination, splitAddress } from './callbackAddress';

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
    options: { redirectTo: string; skipBrowserRedirect?: boolean; queryParams?: Record<string, string> };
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

/**
 * Reads the result of the browser trip. The returned address must match the requested redirect EXACTLY in scheme, host and path
 * (so `tripmate://auth-callbackEVIL`, `tripmate://auth-callback/extra` and `tripmate://other-host/auth-callback` are all refused).
 * Query and fragment may carry the one-time code or an error.
 */
export function parseOAuthCallback(returned: string, redirectTo: string): CallbackParse {
  const expected = splitAddress(redirectTo);
  const got = splitAddress(returned);
  if (!expected || !got) return { kind: 'invalid' };
  if (!sameDestination(expected, got)) return { kind: 'invalid' };
  const params = addressParams(got);
  const error = params.get('error') ?? params.get('error_code');
  if (error) return { kind: 'error', message: error === 'access_denied' ? 'cancelled' : (params.get('error_description') ?? error) };
  const code = params.get('code');
  if (!code || code.length > 512 || !/^[A-Za-z0-9._~-]+$/.test(code)) return { kind: 'invalid' };
  return { kind: 'code', code };
}

/**
 * Google's own account chooser is shown every time (web and phone), so signing out of TripMate and choosing Continue with Google again lets the
 * person pick a DIFFERENT Google account instead of being sent straight back to the previous one. `select_account` never asks for a password
 * (an account that is already signed in to Google is one tap), never signs anyone out of Google and never revokes anything. PKCE, the redirect
 * address and the exact callback check are unchanged.
 */
export const GOOGLE_QUERY_PARAMS = { prompt: 'select_account' } as const;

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
    const { data, error } = await api.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: opts.redirectTo, queryParams: GOOGLE_QUERY_PARAMS, ...(native ? { skipBrowserRedirect: true } : {}) },
    });
    if (error) return { ok: false, message: friendlyAuthError(error) };
    if (!native) return { ok: true, outcome: 'redirecting' };
    if (!data.url) return { ok: false, message: FAILED };

    const result = await opts.browser!.open(data.url, opts.redirectTo);
    if (result.type !== 'success') return { ok: true, outcome: 'cancelled' };
    const parsed = parseOAuthCallback(result.url, opts.redirectTo);
    if (parsed.kind === 'error') return parsed.message === 'cancelled' ? { ok: true, outcome: 'cancelled' } : { ok: false, message: FAILED };
    if (parsed.kind === 'invalid') return { ok: false, message: FAILED };
    handledCodes.add(parsed.code); // a later look at the same return address must not use the one-time code a second time
    const exchanged = await api.exchangeCodeForSession(parsed.code);
    if (exchanged.error) return { ok: false, message: friendlyAuthError(exchanged.error) };
    if (!exchanged.data.session) return { ok: false, message: FAILED };
    return { ok: true, outcome: 'signed_in' };
  } catch (e) {
    const err = e as AuthErrorLike;
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}

/** One-time codes already handed to the exchange in this run. */
const handledCodes = new Set<string>();

export type ResumeOutcome = 'signed_in' | 'cancelled' | 'failed' | 'ignored';

/**
 * Phone: finishes a Google sign-in when the app was started, or restarted, by the return address and no flow of THIS run is waiting for it
 * (Android may end the app's process while the system browser is open). The one-time verifier is kept in secure storage, so the code can still
 * be exchanged. Returns `ignored` for anything that is not our exact callback address, for a code already used, and while a flow is running
 * (that flow does the exchange itself), so a repeated or crafted callback cannot cause a second sign-in.
 */
export async function resumeGoogleCallback(
  api: Pick<OAuthApi, 'exchangeCodeForSession'>,
  returned: string | null | undefined,
  redirectTo: string,
): Promise<ResumeOutcome> {
  if (!returned || inFlight) return 'ignored';
  const parsed = parseOAuthCallback(returned, redirectTo);
  if (parsed.kind === 'error') return parsed.message === 'cancelled' ? 'cancelled' : 'failed';
  if (parsed.kind !== 'code' || handledCodes.has(parsed.code)) return 'ignored';
  handledCodes.add(parsed.code);
  try {
    const exchanged = await api.exchangeCodeForSession(parsed.code);
    return exchanged.error || !exchanged.data.session ? 'failed' : 'signed_in';
  } catch {
    return 'failed';
  }
}
