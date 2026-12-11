import { describe, expect, it } from 'vitest';
import { ONBOARDING_SLIDES, isInviteRoute, shouldShowOnboarding } from './onboarding';

describe('onboarding', () => {
  it('is at most three screens', () => expect(ONBOARDING_SLIDES.length).toBeLessThanOrEqual(3));

  const base = { signedIn: true, pending: true as boolean | null, waitingInvite: false, onInviteRoute: false, dismissed: false };
  it('shows when signed in and the account has not completed it (no platform or clock condition)', () => {
    expect(shouldShowOnboarding(base)).toBe(true);
  });
  it('never shows when signed out (this includes a password-recovery session, which is not signed in)', () => {
    expect(shouldShowOnboarding({ ...base, signedIn: false })).toBe(false);
  });
  it('never shows for a completed account, or while the answer is unknown (loading, failed, database without the update)', () => {
    expect(shouldShowOnboarding({ ...base, pending: false })).toBe(false);
    expect(shouldShowOnboarding({ ...base, pending: null })).toBe(false);
  });
  it('never delays an invitation: not while one is waiting or open', () => {
    expect(shouldShowOnboarding({ ...base, waitingInvite: true })).toBe(false);
    expect(shouldShowOnboarding({ ...base, onInviteRoute: true })).toBe(false);
  });
  it('not again in this session once finished, skipped or deferred', () => {
    expect(shouldShowOnboarding({ ...base, dismissed: true })).toBe(false);
  });
  it('recognises the invitation route', () => {
    expect(isInviteRoute('/join/abc')).toBe(true);
    expect(isInviteRoute('/join')).toBe(true);
    expect(isInviteRoute('/joined')).toBe(false);
    expect(isInviteRoute('/')).toBe(false);
    expect(isInviteRoute(null)).toBe(false);
  });
});
