import { describe, expect, it } from 'vitest';
import { EXPIRED_LINK, parseRecoveryLanding, verifyRecoveryLink } from './passwordRecovery';

const REDIRECT = 'https://tripmate-7sw.pages.dev/reset-password';
const TOKEN = 'b'.repeat(64);

describe('token-hash reset links', () => {
  it('a valid recovery token is read from our own reset address', () => {
    expect(parseRecoveryLanding(`${REDIRECT}?token_hash=${TOKEN}&type=recovery`, REDIRECT)).toEqual({ kind: 'token', tokenHash: TOKEN });
  });
  it('a token of another type, or from another address, is invalid', () => {
    expect(parseRecoveryLanding(`${REDIRECT}?token_hash=${TOKEN}&type=signup`, REDIRECT)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding(`https://evil.example/reset-password?token_hash=${TOKEN}&type=recovery`, REDIRECT)).toEqual({ kind: 'invalid' });
  });
  it('an expired link error is recognised', () => {
    expect(parseRecoveryLanding(`${REDIRECT}#error=access_denied&error_code=otp_expired&error_description=expired`, REDIRECT)).toEqual({ kind: 'link_error', reason: 'expired' });
  });
  it('a valid token is verified with the recovery purpose only, and an expired or used one gives the expired message', async () => {
    const seen: unknown[] = [];
    const ok = { verifyOtp: async (p: unknown) => (seen.push(p), { data: { session: { access_token: 'x' } }, error: null }) };
    expect(await verifyRecoveryLink(ok as never, TOKEN)).toEqual({ ok: true, outcome: 'ready' });
    expect(seen).toEqual([{ token_hash: TOKEN, type: 'recovery' }]);
    const used = { verifyOtp: async () => ({ data: { session: null }, error: { code: 'otp_expired', message: 'Token has expired or is invalid' } }) };
    expect(await verifyRecoveryLink(used as never, TOKEN)).toEqual({ ok: false, message: EXPIRED_LINK });
  });
});
