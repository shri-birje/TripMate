import { describe, expect, it } from 'vitest';
import { ONBOARDING_SLIDES, markOnboardingSeen, onboardingKey, readOnboardingSeen, shouldShowOnboarding } from './onboarding';

const mem = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('onboarding', () => {
  it('is at most three screens', () => expect(ONBOARDING_SLIDES.length).toBeLessThanOrEqual(3));
  it('shows only on a phone, signed in, not yet seen, and not while an invitation is waiting', () => {
    const base = { platform: 'native' as const, signedIn: true, seen: false, waitingInvite: false };
    expect(shouldShowOnboarding(base)).toBe(true);
    expect(shouldShowOnboarding({ ...base, platform: 'web' })).toBe(false);
    expect(shouldShowOnboarding({ ...base, signedIn: false })).toBe(false);
    expect(shouldShowOnboarding({ ...base, seen: true })).toBe(false);
    expect(shouldShowOnboarding({ ...base, waitingInvite: true })).toBe(false);
  });
  it('never flashes before the stored answer is known', () => {
    expect(shouldShowOnboarding({ platform: 'native', signedIn: true, seen: null, waitingInvite: false })).toBe(false);
  });
  it('once seen (finished or skipped) it is remembered per person and does not repeat', async () => {
    const s = mem();
    expect(await readOnboardingSeen(s, 'u1')).toBe(false);
    await markOnboardingSeen(s, 'u1');
    expect(await readOnboardingSeen(s, 'u1')).toBe(true);
    expect(await readOnboardingSeen(s, 'u2')).toBe(false); // another person on the same device still sees it
    expect(s.m.get(onboardingKey('u1'))).toBe('1');
  });
  it('unreadable storage does not trap anyone in the introduction', async () => {
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(await readOnboardingSeen(broken, 'u1')).toBe(true);
    await expect(markOnboardingSeen(broken, 'u1')).resolves.toBeUndefined();
  });
});
