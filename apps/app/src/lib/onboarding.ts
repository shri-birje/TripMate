import type { SceneKind } from './sceneKind';

/**
 * The short, optional introduction for new people: three screens, each skippable, shown once per account (web and phone).
 * It asks for no permission, creates nothing, and never delays an invitation: if the person arrived through an invite or a claim link, it is
 * skipped so they land on the invitation. Acceptance of the legal terms is NOT part of it and cannot be skipped (see LegalGate).
 */
export const ONBOARDING_SLIDES: readonly { key: string; title: string; body: string; scene: SceneKind }[] = [
  { key: 'your-way', title: 'Travel your way', body: 'Solo, with family or with friends. Everyone gets the right view of the trip.', scene: 'mountain' },
  { key: 'spend-smarter', title: 'Spend smarter', body: 'Split costs, keep some private, set a budget and record repayments.', scene: 'coast' },
  { key: 'understand', title: 'Understand your spending', body: 'See where your money went on a trip, and across all your trips.', scene: 'lake' },
];

/**
 * When to show the introduction. The truth lives on the ACCOUNT (profiles.onboarding_completed_at, set by complete_onboarding(), so it holds on every
 * device and after a reinstall); there is no clock rule and no per-device flag. Shown on the web and on the phone alike.
 *   - pending is true only when the database says it has not been shown (see Profile.onboardingPending). While the profile is loading, failed to
 *     load, or comes from a database without the update, it is false / unknown: the introduction is never guessed, never flashed, never a crash.
 *   - Never while a password-recovery session is open (that is not signed in), never while an invitation or claim link is waiting or open, and
 *     not again in this session once it was dismissed or deferred.
 * Acceptance of the legal terms is a different gate (LegalGate) and is not part of this.
 */
export function shouldShowOnboarding(a: { signedIn: boolean; pending: boolean | null; waitingInvite: boolean; onInviteRoute: boolean; dismissed: boolean }): boolean {
  if (!a.signedIn || a.pending !== true) return false;
  return !a.waitingInvite && !a.onInviteRoute && !a.dismissed;
}

/** The invitation / claim-link screen: the introduction must never sit in front of it. */
export const isInviteRoute = (pathname: string | null | undefined): boolean => typeof pathname === 'string' && /^\/join(\/|$)/.test(pathname);
