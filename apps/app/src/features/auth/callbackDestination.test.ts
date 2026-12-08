import { describe, expect, it } from 'vitest';
import { callbackDestination } from './callbackDestination';

describe('callbackDestination', () => {
  it('goes to sign-in when not signed in, even with a remembered invite', () => {
    expect(callbackDestination(false, null)).toBe('/sign-in');
    expect(callbackDestination(false, 'a'.repeat(32))).toBe('/sign-in');
  });
  it('goes home when signed in with no invite', () => expect(callbackDestination(true, null)).toBe('/'));
  it('never builds a path from a malformed value', () => {
    expect(callbackDestination(true, 'https://evil.example')).toBe('/');
    expect(callbackDestination(true, '../../x')).toBe('/');
  });
});
