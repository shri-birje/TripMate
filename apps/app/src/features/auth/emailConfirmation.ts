/**
 * Confirms an email address from a link (token-hash flow), without signing anyone in. The server marks the address confirmed; the app does not create
 * a session on the device the link was opened on, so a link opened on a shared or different device cannot sign that device into the account. The
 * person then signs in normally.
 */
export type ConfirmOutcome = { ok: true } | { ok: false; message: string };

export const CONFIRM_EXPIRED = 'This confirmation link has expired or was already used. Sign in: if your address is not confirmed yet, request a new confirmation email from sign-up.';
const CONFIRM_NETWORK = "Can't reach the server. Check your internet connection and try again.";
const CONFIRM_OTHER = 'Something went wrong while confirming. Please try again.';

export async function confirmEmailToken(
  fetchImpl: typeof fetch,
  supabaseUrl: string,
  publishableKey: string,
  link: { tokenHash: string; type: 'signup' | 'email_change' },
): Promise<ConfirmOutcome> {
  let res: Response;
  try {
    res = await fetchImpl(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/verify`, {
      method: 'POST',
      headers: { apikey: publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ type: link.type, token_hash: link.tokenHash }),
      credentials: 'omit',
    });
  } catch {
    return { ok: false, message: CONFIRM_NETWORK };
  }
  if (res.ok) {
    // the reply carries a session; it is deliberately discarded (nothing is stored on this device)
    await res.text().catch(() => '');
    return { ok: true };
  }
  const body = (await res.json().catch(() => ({}))) as { error_code?: string; code?: string };
  const code = body.error_code ?? body.code ?? '';
  if (res.status === 403 || res.status === 401 || res.status === 400 || code === 'otp_expired') return { ok: false, message: CONFIRM_EXPIRED };
  return { ok: false, message: res.status >= 500 ? CONFIRM_OTHER : CONFIRM_OTHER };
}
