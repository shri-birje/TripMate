/**
 * Email links that carry a one-time token hash (Supabase's token-hash flow). Unlike the PKCE code, the token does not depend on the browser that asked
 * for the email, so a link requested on a laptop works on a phone. Each link names its purpose (`type`), and only the expected purpose is accepted,
 * so a confirmation link can never be used as a password reset or the other way round.
 *
 * Security notes (see docs/SECURITY.md):
 *   - Verification is never automatic: the screen shows the person what it is and only verifies after they tap a button, so an email scanner that
 *     opens the link cannot consume it.
 *   - The token is read once from the address and removed from the address bar; it is never logged, displayed or sent anywhere but Supabase.
 *   - No parameter is used as a redirect destination (no open redirect).
 */
export type LinkType = 'recovery' | 'signup' | 'email_change';

export const TOKEN_HASH_PATTERN = /^[A-Za-z0-9._~-]{16,200}$/;

export interface TokenLink {
  tokenHash: string;
  type: LinkType;
}

/** Reads the token from an address. `expect` is the only purpose this screen accepts. Returns null when there is no token at all. */
export function readTokenLink(params: URLSearchParams, expect: LinkType): TokenLink | 'invalid' | null {
  const hash = params.get('token_hash');
  const type = params.get('type');
  if (hash === null && type === null) return null;
  if (type !== expect || hash === null || !TOKEN_HASH_PATTERN.test(hash)) return 'invalid';
  return { tokenHash: hash, type: expect };
}

/** The parameters that carry the token, to be removed from the address after they are read. */
export const TOKEN_PARAMS = ['token_hash', 'type'] as const;

/** Removes the token from the address bar (web), keeping the path. Nothing else in the address is touched. */
export function scrubTokenFromAddress(href: string): string {
  const url = new URL(href);
  for (const p of TOKEN_PARAMS) url.searchParams.delete(p);
  return url.pathname + (url.search ? url.search : '') + url.hash;
}
