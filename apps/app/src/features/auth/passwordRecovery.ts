import { validate, NewPasswordSchema, PasswordResetRequestSchema } from '@tripmate/core';
import { friendlyAuthError, type AuthErrorLike } from './authErrors';
import type { AuthResult } from './authService';
import { addressParams, sameDestination, splitAddress } from './callbackAddress';
import { readTokenLink } from './authLinks';

/**
 * Password recovery, through Supabase Auth only (resetPasswordForEmail, the PKCE code exchange, updateUser). No custom token system.
 *
 *   1. requestPasswordReset  asks Supabase to email a link. The answer is the same for every well-formed email, so the screen never
 *                            reveals who has an account.
 *   2. The link opens /reset-password with a one-time `?code=` (or an error). parseRecoveryLanding reads it, accepting only our exact
 *      address (scheme, host and path), never the Google callback address.
 *   3. beginRecovery         (phone only; the website's client does this itself) exchanges the code for a RECOVERY session. Supabase marks
 *                            this session `PASSWORD_RECOVERY`, and the app treats it as "may only set a new password", never as signed in.
 *   4. finishRecovery        sets the new password, then ends EVERY session of the account (global sign-out), so a stolen old session
 *                            does not survive the reset, and the person signs in again with the new password.
 *   5. cancelRecovery        ends the recovery session on this device without changing anything.
 *
 * The code, tokens and passwords are never logged and never put in a message.
 */
export interface RecoveryApi {
  resetPasswordForEmail(email: string, options: { redirectTo: string }): PromiseLike<{ error: AuthErrorLike | null }>;
  exchangeCodeForSession(code: string): PromiseLike<{ data: { session: unknown | null }; error: AuthErrorLike | null }>;
  verifyOtp(params: { token_hash: string; type: 'recovery' }): PromiseLike<{ data: { session: unknown | null }; error: AuthErrorLike | null }>;
  updateUser(attributes: { password: string }): PromiseLike<{ error: AuthErrorLike | null }>;
  signOut(args?: { scope?: 'local' | 'global' | 'others' }): PromiseLike<{ error: AuthErrorLike | null }>;
}

/** How long to wait before the "send again" button works (Supabase also rate-limits recovery emails per address). */
export const RECOVERY_RESEND_SECONDS = 60;

export const EXPIRED_LINK = 'This reset link has expired or was already used. Request a new one.';
export const UNUSABLE_HERE =
  "This reset link can't be used here. It may have expired, been used already, or been opened somewhere other than the browser or phone where you asked for it. Request a new link on the device where you will use it.";
export const NO_LINK = 'Open the reset link from your email on this device, or request a new one.';
const SESSION_ENDED = 'Your reset session has ended. Request a new link to continue.';
const SAME_PASSWORD = 'That is already your password. Choose a different one.';

const isVerifierMissing = (e: AuthErrorLike) => e.name === 'AuthPKCECodeVerifierMissingError' || /code verifier/i.test(e.message ?? '');
const isSessionMissing = (e: AuthErrorLike) =>
  e.name === 'AuthSessionMissingError' || e.code === 'session_not_found' || e.code === 'refresh_token_not_found' || e.code === 'no_authorization';
const EXPIRED_CODES = new Set(['otp_expired', 'flow_state_expired', 'flow_state_not_found', 'bad_code_verifier', 'validation_failed', 'otp_disabled']);

// ------------------------------------------------------------------------------------------------ 1. ask for the email

/** Always `sent` for a well-formed email (also when the address is unknown), so the screen cannot be used to look up accounts. */
export async function requestPasswordReset(api: RecoveryApi, input: unknown, redirectTo: string): Promise<AuthResult<'sent'>> {
  const v = validate(PasswordResetRequestSchema, input);
  if (!v.ok) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: v.errors };
  try {
    const { error } = await api.resetPasswordForEmail(v.data.email, { redirectTo });
    // An unknown address is not an error worth showing: the same neutral answer is given.
    if (error && error.code !== 'user_not_found' && error.code !== 'email_not_found') return { ok: false, message: friendlyAuthError(error) };
    return { ok: true, outcome: 'sent' };
  } catch (e) {
    const err = e as AuthErrorLike;
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}

// ------------------------------------------------------------------------------------------------ 2. read the link

export type RecoveryLanding =
  | { kind: 'code'; code: string }
  | { kind: 'token'; tokenHash: string } // the email-link flow: works on any device; verified only when the person taps Continue
  | { kind: 'link_error'; reason: 'expired' | 'other' }
  | { kind: 'none' } // the page was opened without a link (typed address, bookmark)
  | { kind: 'invalid' }; // another address, another path, or a malformed code

/** Reads the address the reset link brought the person to. Only our own `redirect` (exact scheme, host and path) is trusted. */
export function parseRecoveryLanding(returned: string | null | undefined, redirect: string): RecoveryLanding {
  if (!returned) return { kind: 'none' };
  const expected = splitAddress(redirect);
  const got = splitAddress(returned);
  if (!expected || !got || !sameDestination(expected, got)) return { kind: 'invalid' };
  const params = addressParams(got);
  const error = params.get('error') ?? params.get('error_code');
  if (error) {
    const expired = params.get('error_code') === 'otp_expired' || /expired|invalid/i.test(params.get('error_description') ?? '');
    return { kind: 'link_error', reason: expired ? 'expired' : 'other' };
  }
  const token = readTokenLink(params, 'recovery');
  if (token === 'invalid') return { kind: 'invalid' };
  if (token) return { kind: 'token', tokenHash: token.tokenHash };
  const code = params.get('code');
  if (!code) return got.query || got.fragment ? { kind: 'invalid' } : { kind: 'none' };
  if (code.length > 512 || !/^[A-Za-z0-9._~-]+$/.test(code)) return { kind: 'invalid' };
  return { kind: 'code', code };
}

// ------------------------------------------------------------------------------------------------ 3. recovery session

/** Phone: exchanges the one-time code for the recovery session. (The website's client reads the code from the address by itself.) */
export async function beginRecovery(api: RecoveryApi, code: string): Promise<AuthResult<'ready'>> {
  try {
    const { data, error } = await api.exchangeCodeForSession(code);
    if (error) {
      if (isVerifierMissing(error)) return { ok: false, message: UNUSABLE_HERE };
      if (error.code && EXPIRED_CODES.has(error.code)) return { ok: false, message: EXPIRED_LINK };
      return { ok: false, message: friendlyAuthError(error) };
    }
    if (!data.session) return { ok: false, message: EXPIRED_LINK };
    return { ok: true, outcome: 'ready' };
  } catch (e) {
    const err = e as AuthErrorLike;
    if (isVerifierMissing(err)) return { ok: false, message: UNUSABLE_HERE };
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}

/**
 * Token-hash link (any device): verifies the one-time token for a recovery session. Called only after the person taps Continue. An expired, used or
 * unknown token is refused by the server and reported as an expired link.
 */
export async function verifyRecoveryLink(api: RecoveryApi, tokenHash: string): Promise<AuthResult<'ready'>> {
  try {
    const { data, error } = await api.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
    if (error) {
      if ((error.code && EXPIRED_CODES.has(error.code)) || /expired|invalid|already/i.test(error.message ?? '')) return { ok: false, message: EXPIRED_LINK };
      return { ok: false, message: friendlyAuthError(error) };
    }
    if (!data.session) return { ok: false, message: EXPIRED_LINK };
    return { ok: true, outcome: 'ready' };
  } catch (e) {
    const err = e as AuthErrorLike;
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}

/** Sets the new password, then ends every session of the account. Signing in again with the new password is the next step. */
export async function finishRecovery(api: RecoveryApi, input: unknown): Promise<AuthResult<'updated'>> {
  const v = validate(NewPasswordSchema, input);
  if (!v.ok) return { ok: false, message: 'Please fix the highlighted fields.', fieldErrors: v.errors };
  try {
    const { error } = await api.updateUser({ password: v.data.password });
    if (error) {
      if (error.code === 'same_password') return { ok: false, message: SAME_PASSWORD, fieldErrors: { password: SAME_PASSWORD } };
      if (isSessionMissing(error)) return { ok: false, message: SESSION_ENDED };
      return { ok: false, message: friendlyAuthError(error) };
    }
  } catch (e) {
    const err = e as AuthErrorLike;
    if (isSessionMissing(err)) return { ok: false, message: SESSION_ENDED };
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
  // The password is changed. End every session of the account; if the server cannot be reached, at least end this device's.
  try {
    const { error } = await api.signOut({ scope: 'global' });
    if (error) await api.signOut({ scope: 'local' });
  } catch {
    try {
      await api.signOut({ scope: 'local' });
    } catch {
      /* the password is already changed; the next start-up drops an unusable recovery session */
    }
  }
  return { ok: true, outcome: 'updated' };
}

/** Ends the recovery session on this device without changing the password. */
export async function cancelRecovery(api: RecoveryApi): Promise<AuthResult<'cancelled'>> {
  try {
    const { error } = await api.signOut({ scope: 'local' });
    if (error) return { ok: false, message: friendlyAuthError(error) };
    return { ok: true, outcome: 'cancelled' };
  } catch (e) {
    const err = e as AuthErrorLike;
    return { ok: false, message: friendlyAuthError({ name: err?.name, message: err?.message }) };
  }
}

// ------------------------------------------------------------------------------------------------ state rules (pure)

/** Whether the current session is a recovery session, as auth events arrive. A recovery session never counts as "signed in". */
export function nextRecoveringFlag(event: string, current: boolean): boolean {
  if (event === 'PASSWORD_RECOVERY') return true;
  if (event === 'SIGNED_OUT') return false;
  return current;
}
