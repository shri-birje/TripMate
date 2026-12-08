import type { SceneKind } from './sceneKind';

/**
 * The short, optional introduction for new phone users: three screens, each skippable, shown once per person per device.
 * It asks for no permission, creates nothing, and never delays an invitation: if the person arrived through an invite or a claim link, it is
 * skipped so they land on the invitation. Acceptance of the legal terms is NOT part of it and cannot be skipped (see LegalGate).
 */
export const ONBOARDING_SLIDES: readonly { key: string; title: string; body: string; scene: SceneKind }[] = [
  { key: 'your-way', title: 'Travel your way', body: 'Solo, with family or with friends. Everyone gets the right view of the trip.', scene: 'mountain' },
  { key: 'spend-smarter', title: 'Spend smarter', body: 'Split costs, keep some private, set a budget and record repayments.', scene: 'coast' },
  { key: 'understand', title: 'Understand your spending', body: 'See where your money went on a trip, and across all your trips.', scene: 'lake' },
];

export const onboardingKey = (userId: string) => `tripmate.onboarded.${userId}`;

export interface KeyValue {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
}

export function shouldShowOnboarding(a: { platform: 'web' | 'native'; signedIn: boolean; seen: boolean | null; waitingInvite: boolean }): boolean {
  // `seen === null` = not read yet: never flash the introduction before we know
  if (a.platform !== 'native' || !a.signedIn || a.seen === null) return false;
  return !a.seen && !a.waitingInvite;
}

export async function readOnboardingSeen(store: KeyValue, userId: string): Promise<boolean> {
  try {
    return (await store.getItem(onboardingKey(userId))) === '1';
  } catch {
    return true; // storage unreadable: do not show it every time
  }
}

export async function markOnboardingSeen(store: KeyValue, userId: string): Promise<void> {
  try {
    await store.setItem(onboardingKey(userId), '1');
  } catch {
    /* it may show again next time; harmless */
  }
}
