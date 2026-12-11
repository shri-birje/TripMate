/** The arithmetic of the elastic edge feedback and the pull-to-refresh gesture. Pure, so it is tested without a screen or a phone. */

/** How far the content may be stretched at most, in px. */
export const STRETCH_LIMIT = 96;
/** The raw drag, in px, past which letting go starts a refresh. */
export const REFRESH_PULL = 110;
/** Where the content rests, in px, while a refresh is running (the spinner sits above it). */
export const REFRESH_HOLD = 56;
/** The default height, from the top of the page, inside which a pull may start a refresh. Below it the pull only stretches. */
export const DEFAULT_REFRESH_ZONE = 320;

/** The rubber band: the first pixels follow the finger almost one to one, then it gets harder and never passes `limit`. */
export function rubber(drag: number, limit: number = STRETCH_LIMIT): number {
  if (!(drag > 0)) return 0;
  return limit * (1 - Math.exp(-drag / limit));
}

export type Edge = 'top' | 'bottom';

/**
 * Whether a vertical drag has run into an edge of the page, and which: pulling down while at the very top, or pushing up while at the very bottom
 * (a page that fits on the screen has both edges). Sideways-dominant or tiny movements never count, so normal scrolling and taps are left alone.
 */
export function edgeOfDrag(p: { dx: number; dy: number; offsetY: number; maxOffsetY: number }): Edge | null {
  const { dx, dy, offsetY, maxOffsetY } = p;
  if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx) * 1.5) return null;
  if (dy > 0 && offsetY <= 0.5) return 'top';
  if (dy < 0 && offsetY >= maxOffsetY - 0.5) return 'bottom';
  return null;
}

/** A pull may start a refresh only when it began at the top of the page, inside the refresh zone (header, summary, tabs), and a refresh is available. */
export function mayRefresh(p: { startedAtTop: boolean; startY: number; zone: number; hasRefresh: boolean }): boolean {
  return p.hasRefresh && p.startedAtTop && p.startY >= 0 && p.startY <= p.zone;
}
