import { describe, expect, it } from 'vitest';
import { ONBOARDING_SLIDES, isInviteRoute, pageAt, shouldShowOnboarding } from './onboarding';

describe('onboarding', () => {
  it('is four short screens, each with a title, a short sentence and visual cues', () => {
    expect(ONBOARDING_SLIDES).toHaveLength(4);
    for (const s of ONBOARDING_SLIDES) {
      expect(s.title.length).toBeLessThanOrEqual(40);
      expect(s.body.length).toBeLessThanOrEqual(130);
      expect(s.cues.length).toBeGreaterThanOrEqual(3);
    }
  });
  it('promises only what exists: no payments, conversion or assistants', () => {
    const text = ONBOARDING_SLIDES.map((s) => [s.title, s.body, ...s.cues.map((c) => c.label)].join(' ')).join(' ').toLowerCase();
    for (const banned of ['pay now', 'payment gateway', 'convert', 'exchange rate', ' ai ', 'assistant', 'app store', 'play store']) expect(text).not.toContain(banned);
  });
  it('uses real previews of the app for the product screens', () => {
    expect(ONBOARDING_SLIDES.map((s) => s.preview)).toEqual([null, 'plan', 'expenses', 'budget']);
  });
  it('pageAt maps a scroll position to a screen and never leaves the range', () => {
    expect(pageAt(0, 400, 4)).toBe(0);
    expect(pageAt(190, 400, 4)).toBe(0);
    expect(pageAt(210, 400, 4)).toBe(1);
    expect(pageAt(5000, 400, 4)).toBe(3);
    expect(pageAt(-50, 400, 4)).toBe(0);
    expect(pageAt(100, 0, 4)).toBe(0);
  });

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
