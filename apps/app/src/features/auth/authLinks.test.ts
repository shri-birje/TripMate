import { describe, expect, it } from 'vitest';
import { TOKEN_HASH_PATTERN, readTokenLink, scrubTokenFromAddress } from './authLinks';

const TOKEN = 'a'.repeat(64);

describe('readTokenLink', () => {
  it('accepts exactly the purpose the screen expects', () => {
    expect(readTokenLink(new URLSearchParams(`token_hash=${TOKEN}&type=recovery`), 'recovery')).toEqual({ tokenHash: TOKEN, type: 'recovery' });
    expect(readTokenLink(new URLSearchParams(`token_hash=${TOKEN}&type=signup`), 'signup')).toEqual({ tokenHash: TOKEN, type: 'signup' });
  });
  it('refuses a link meant for another purpose (a confirmation is never a password reset)', () => {
    expect(readTokenLink(new URLSearchParams(`token_hash=${TOKEN}&type=signup`), 'recovery')).toBe('invalid');
    expect(readTokenLink(new URLSearchParams(`token_hash=${TOKEN}&type=recovery`), 'signup')).toBe('invalid');
    expect(readTokenLink(new URLSearchParams(`token_hash=${TOKEN}&type=magiclink`), 'recovery')).toBe('invalid');
  });
  it('refuses a malformed or missing token, and returns null when the address has no token at all', () => {
    expect(readTokenLink(new URLSearchParams('type=recovery'), 'recovery')).toBe('invalid');
    expect(readTokenLink(new URLSearchParams(`token_hash=${'x'.repeat(300)}&type=recovery`), 'recovery')).toBe('invalid');
    expect(readTokenLink(new URLSearchParams('token_hash=a b&type=recovery'), 'recovery')).toBe('invalid');
    expect(readTokenLink(new URLSearchParams(''), 'recovery')).toBeNull();
  });
  it('the token pattern allows Supabase token hashes and nothing that could be markup or a path', () => {
    expect(TOKEN_HASH_PATTERN.test(TOKEN)).toBe(true);
    for (const bad of ['<script>', '../../x', 'https://evil.example', 'a;b', '']) expect(TOKEN_HASH_PATTERN.test(bad)).toBe(false);
  });
});

describe('scrubTokenFromAddress', () => {
  it('removes only the token parameters and keeps the path and anything else', () => {
    expect(scrubTokenFromAddress(`https://tripmate-7sw.pages.dev/reset-password?token_hash=${TOKEN}&type=recovery`)).toBe('/reset-password');
    expect(scrubTokenFromAddress(`https://x.example/reset-password?foo=1&token_hash=${TOKEN}&type=recovery#frag`)).toBe('/reset-password?foo=1#frag');
  });
});
