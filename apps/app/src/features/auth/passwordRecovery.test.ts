import { describe, expect, it, vi } from 'vitest';
import {
  EXPIRED_LINK,
  NO_LINK,
  RECOVERY_RESEND_SECONDS,
  UNUSABLE_HERE,
  beginRecovery,
  cancelRecovery,
  finishRecovery,
  nextRecoveringFlag,
  parseRecoveryLanding,
  requestPasswordReset,
  type RecoveryApi,
} from './passwordRecovery';

const WEB = 'http://localhost:8081/reset-password';
const PHONE = 'tripmate://reset-password';

function api(over: Partial<RecoveryApi> = {}): RecoveryApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    resetPasswordForEmail: vi.fn(async () => {
      calls.push('reset');
      return { error: null };
    }),
    verifyOtp: vi.fn(async () => {
      calls.push('verify');
      return { data: { session: { ok: true } }, error: null };
    }),
    exchangeCodeForSession: vi.fn(async () => {
      calls.push('exchange');
      return { data: { session: { ok: true } }, error: null };
    }),
    updateUser: vi.fn(async () => {
      calls.push('update');
      return { error: null };
    }),
    signOut: vi.fn(async (args?: { scope?: string }) => {
      calls.push(`signOut:${args?.scope ?? 'default'}`);
      return { error: null };
    }),
    ...over,
  };
}

describe('requestPasswordReset', () => {
  it('asks Supabase for a reset link with our own redirect and a normalised email', async () => {
    const a = api();
    const r = await requestPasswordReset(a, { email: '  Asha@Example.com ' }, PHONE);
    expect(r).toEqual({ ok: true, outcome: 'sent' });
    expect(a.resetPasswordForEmail).toHaveBeenCalledWith('asha@example.com', { redirectTo: PHONE });
  });
  it('gives the same answer when the address is not registered (no enumeration)', async () => {
    for (const code of ['user_not_found', 'email_not_found']) {
      const a = api({ resetPasswordForEmail: vi.fn(async () => ({ error: { code, message: 'No user for this email' } })) });
      expect(await requestPasswordReset(a, { email: 'nobody@example.com' }, PHONE)).toEqual({ ok: true, outcome: 'sent' });
    }
  });
  it('rejects a malformed address before anything is sent', async () => {
    const a = api();
    const r = await requestPasswordReset(a, { email: 'not-an-email' }, PHONE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors?.email).toBeTruthy();
    expect(a.resetPasswordForEmail).not.toHaveBeenCalled();
  });
  it('explains a rate limit and a network failure in plain words', async () => {
    const limited = api({ resetPasswordForEmail: vi.fn(async () => ({ error: { code: 'over_email_send_rate_limit' } })) });
    const r1 = await requestPasswordReset(limited, { email: 'a@b.co' }, PHONE);
    expect(!r1.ok && r1.message).toMatch(/Too many emails/);
    const down = api({
      resetPasswordForEmail: vi.fn(async () => {
        throw Object.assign(new Error('Failed to fetch'), { name: 'TypeError' });
      }),
    });
    const r2 = await requestPasswordReset(down, { email: 'a@b.co' }, PHONE);
    expect(!r2.ok && r2.message).toMatch(/Can't reach the server/);
  });
  it('waits a minute before allowing "send again"', () => expect(RECOVERY_RESEND_SECONDS).toBe(60));
});

describe('parseRecoveryLanding only trusts our own reset address', () => {
  it('reads the one-time code (web and phone)', () => {
    expect(parseRecoveryLanding(`${WEB}?code=abc-123&flow_id=xyz`, WEB)).toEqual({ kind: 'code', code: 'abc-123' });
    expect(parseRecoveryLanding(`${PHONE}?code=abc-123`, PHONE)).toEqual({ kind: 'code', code: 'abc-123' });
  });
  it('is never satisfied by the Google callback address', () => {
    expect(parseRecoveryLanding('tripmate://auth-callback?code=abc', PHONE)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding('http://localhost:8081/auth-callback?code=abc', WEB)).toEqual({ kind: 'invalid' });
  });
  it('refuses look-alike, extended and other-host addresses', () => {
    expect(parseRecoveryLanding('tripmate://reset-passwordEVIL?code=abc', PHONE)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding('tripmate://reset-password/extra?code=abc', PHONE)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding('tripmate://evil.example/reset-password?code=abc', PHONE)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding('http://localhost:8082/reset-password?code=abc', WEB)).toEqual({ kind: 'invalid' });
  });
  it('recognises an expired or already-used link (error in the query or the fragment)', () => {
    expect(parseRecoveryLanding(`${WEB}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`, WEB)).toEqual({
      kind: 'link_error',
      reason: 'expired',
    });
    expect(parseRecoveryLanding(`${PHONE}?error=access_denied&error_code=otp_expired`, PHONE)).toEqual({ kind: 'link_error', reason: 'expired' });
    expect(parseRecoveryLanding(`${PHONE}?error=server_error`, PHONE)).toEqual({ kind: 'link_error', reason: 'other' });
  });
  it('reports "none" when the page is opened without a link, and refuses odd codes', () => {
    expect(parseRecoveryLanding(null, WEB)).toEqual({ kind: 'none' });
    expect(parseRecoveryLanding(WEB, WEB)).toEqual({ kind: 'none' });
    expect(parseRecoveryLanding(`${WEB}?code=${'a'.repeat(600)}`, WEB)).toEqual({ kind: 'invalid' });
    expect(parseRecoveryLanding(`${WEB}?code=a b<script>`, WEB)).toEqual({ kind: 'invalid' });
  });
});

describe('beginRecovery (phone: one-time code -> recovery session)', () => {
  it('exchanges the code once and reports ready', async () => {
    const a = api();
    expect(await beginRecovery(a, 'abc')).toEqual({ ok: true, outcome: 'ready' });
    expect(a.exchangeCodeForSession).toHaveBeenCalledWith('abc');
  });
  it('explains a link opened where it was not requested (verifier missing)', async () => {
    const a = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: { name: 'AuthPKCECodeVerifierMissingError', message: 'PKCE code verifier not found in storage.' } })) });
    expect(await beginRecovery(a, 'abc')).toEqual({ ok: false, message: UNUSABLE_HERE });
  });
  it('explains an expired or already-used code', async () => {
    for (const code of ['otp_expired', 'flow_state_expired', 'flow_state_not_found', 'bad_code_verifier']) {
      const a = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: { code } })) });
      expect(await beginRecovery(a, 'abc')).toEqual({ ok: false, message: EXPIRED_LINK });
    }
  });
  it('treats an answer without a session as an expired link', async () => {
    const a = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: null })) });
    expect(await beginRecovery(a, 'abc')).toEqual({ ok: false, message: EXPIRED_LINK });
  });
  it('explains a network failure', async () => {
    const a = api({
      exchangeCodeForSession: vi.fn(async () => {
        throw Object.assign(new Error('Network request failed'), { name: 'AuthRetryableFetchError' });
      }),
    });
    const r = await beginRecovery(a, 'abc');
    expect(!r.ok && r.message).toMatch(/Can't reach the server/);
  });
  it('never puts the code in a message', async () => {
    const a = api({ exchangeCodeForSession: vi.fn(async () => ({ data: { session: null }, error: { code: 'otp_expired', message: 'code SECRET-CODE-123 expired' } })) });
    const r = await beginRecovery(a, 'SECRET-CODE-123');
    expect(JSON.stringify(r)).not.toContain('SECRET-CODE-123');
  });
});

describe('finishRecovery (new password, then end every session)', () => {
  const good = { password: 'Trip2026ok', confirmPassword: 'Trip2026ok' };

  it('sets the password, then signs out EVERY session of the account', async () => {
    const a = api();
    expect(await finishRecovery(a, good)).toEqual({ ok: true, outcome: 'updated' });
    expect(a.calls).toEqual(['update', 'signOut:global']);
    expect(a.updateUser).toHaveBeenCalledWith({ password: 'Trip2026ok' });
  });
  it('uses the registration rules and never calls Supabase for invalid input', async () => {
    const a = api();
    for (const bad of [
      { password: 'short1', confirmPassword: 'short1' },
      { password: 'onlyletters', confirmPassword: 'onlyletters' },
      { password: 'Trip2026ok', confirmPassword: 'Trip2026no' },
      { password: 'Trip2026ok', confirmPassword: '' },
    ]) {
      const r = await finishRecovery(a, bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.fieldErrors).toBeTruthy();
    }
    expect(a.updateUser).not.toHaveBeenCalled();
    expect(a.signOut).not.toHaveBeenCalled();
  });
  it('does not sign out when the password could not be changed', async () => {
    const a = api({ updateUser: vi.fn(async () => ({ error: { code: 'weak_password' } })) });
    const r = await finishRecovery(a, good);
    expect(!r.ok && r.message).toMatch(/too easy to guess/);
    expect(a.signOut).not.toHaveBeenCalled();
  });
  it('says so when the new password equals the current one', async () => {
    const a = api({ updateUser: vi.fn(async () => ({ error: { code: 'same_password' } })) });
    const r = await finishRecovery(a, good);
    expect(!r.ok && r.message).toMatch(/already your password/);
    expect(!r.ok && r.fieldErrors?.password).toBeTruthy();
  });
  it('explains an ended recovery session', async () => {
    for (const err of [{ code: 'session_not_found' }, { name: 'AuthSessionMissingError', message: 'Auth session missing!' }]) {
      const a = api({ updateUser: vi.fn(async () => ({ error: err })) });
      const r = await finishRecovery(a, good);
      expect(!r.ok && r.message).toMatch(/reset session has ended/);
      expect(a.signOut).not.toHaveBeenCalled();
    }
  });
  it('still succeeds when the global sign-out fails, by ending at least this device', async () => {
    let n = 0;
    const a = api({
      signOut: vi.fn(async () => {
        n += 1;
        return n === 1 ? { error: { message: 'x' } } : { error: null };
      }),
    });
    expect(await finishRecovery(a, good)).toEqual({ ok: true, outcome: 'updated' });
    expect(a.signOut).toHaveBeenNthCalledWith(1, { scope: 'global' });
    expect(a.signOut).toHaveBeenNthCalledWith(2, { scope: 'local' });
  });
  it('never puts the password in a message', async () => {
    const a = api({ updateUser: vi.fn(async () => ({ error: { code: 'unexpected', message: 'password Trip2026ok rejected' } })) });
    const r = await finishRecovery(a, good);
    expect(JSON.stringify(r)).not.toContain('Trip2026ok');
  });
});

describe('cancelRecovery', () => {
  it('ends this device only and changes nothing else', async () => {
    const a = api();
    expect(await cancelRecovery(a)).toEqual({ ok: true, outcome: 'cancelled' });
    expect(a.calls).toEqual(['signOut:local']);
  });
});

describe('a recovery session is never signed in (state rule)', () => {
  it('turns on with PASSWORD_RECOVERY and stays on through token renewal and updates', () => {
    let flag = nextRecoveringFlag('PASSWORD_RECOVERY', false);
    expect(flag).toBe(true);
    for (const ev of ['TOKEN_REFRESHED', 'USER_UPDATED', 'INITIAL_SESSION', 'SIGNED_IN']) flag = nextRecoveringFlag(ev, flag);
    expect(flag).toBe(true);
  });
  it('turns off only on sign-out', () => expect(nextRecoveringFlag('SIGNED_OUT', true)).toBe(false));
  it('is not turned on by an ordinary or Google sign-in', () => {
    for (const ev of ['SIGNED_IN', 'INITIAL_SESSION', 'TOKEN_REFRESHED']) expect(nextRecoveringFlag(ev, false)).toBe(false);
  });
});

describe('messages', () => {
  it('are distinct and plain', () => {
    expect(new Set([EXPIRED_LINK, UNUSABLE_HERE, NO_LINK]).size).toBe(3);
  });
});
