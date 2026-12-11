import type { PreviewKey } from '../features/site/siteContent';
import type { IconName } from '../components/Icon';
import type { PhotoSlug } from './photoCatalog';
import type { SceneKind } from './sceneKind';

/**
 * The short, optional introduction for new people: four swipeable screens, each skippable, shown once per account (web and phone).
 * It asks for no permission, creates nothing, and never delays an invitation: if the person arrived through an invitation or a claim link, it is
 * skipped so they land on the invitation. Acceptance of the legal terms is NOT part of it and cannot be skipped (see LegalGate).
 * Only things the app really does are described; TripMate keeps the tally and never handles money.
 */
export interface OnboardingSlide {
  key: string;
  title: string;
  body: string;
  /** A scenic photograph behind the picture, with a fallback illustration. */
  scene: SceneKind;
  photo: PhotoSlug;
  /** A screenshot of the real app (synthetic data) shown in a phone; null for the opening screen. */
  preview: PreviewKey | null;
  /** Short visual cues instead of a feature list. */
  cues: { icon: IconName; label: string }[];
}

export const ONBOARDING_SLIDES: readonly OnboardingSlide[] = [
  {
    key: 'welcome',
    title: 'Your journey starts here',
    body: 'Organise trips, plan together and keep every shared cost in one place.',
    scene: 'mountain',
    photo: 'mountain-1',
    preview: null,
    cues: [
      { icon: 'route', label: 'Trips' },
      { icon: 'split', label: 'Expenses' },
      { icon: 'users', label: 'Together' },
    ],
  },
  {
    key: 'plan',
    title: 'Plan together, travel better',
    body: 'Build the itinerary, share packing lists and tasks, and let the group decide with polls.',
    scene: 'lake',
    photo: 'lake-1',
    preview: 'plan',
    cues: [
      { icon: 'route', label: 'Itinerary' },
      { icon: 'bag', label: 'Packing' },
      { icon: 'check', label: 'Tasks' },
      { icon: 'users', label: 'Polls and invites' },
    ],
  },
  {
    key: 'split',
    title: 'Split expenses, not friendships',
    body: 'Record who paid, split it your way and see who owes whom. You settle up outside the app and record it here.',
    scene: 'coast',
    photo: 'beach-1',
    preview: 'expenses',
    cues: [
      { icon: 'lock', label: 'Shared or private' },
      { icon: 'split', label: 'Four ways to split' },
      { icon: 'scale', label: 'Live balances' },
      { icon: 'check', label: 'Repayments' },
    ],
  },
  {
    key: 'spend',
    title: 'Travel smarter, spend better',
    body: 'Set trip and personal budgets in your trip’s currency, and see where the money goes across all your trips.',
    scene: 'coast',
    photo: 'cliffs-1',
    preview: 'budget',
    cues: [
      { icon: 'tag', label: 'Category budgets' },
      { icon: 'insights', label: 'Insights' },
      { icon: 'globe', label: 'Many currencies' },
    ],
  },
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

/** The page a horizontal position belongs to (clamped), for a paged scroller `width` px wide. */
export function pageAt(x: number, width: number, count: number): number {
  if (!(width > 0) || !Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(x / width)));
}
