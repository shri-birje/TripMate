/**
 * Rubber-band overscroll and pull-to-refresh, as pure logic (no React, no animation), so every rule is unit-tested without a phone.
 *
 * Why this exists: Android's own ScrollView stops dead at its ends (or shows a glow or a stretch). To get an iOS-style bounce the whole scrollable
 * content is moved beyond its boundary by a transform while the finger drags, and springs back on release (see useElastic, which draws it).
 * The platform's RefreshControl cannot be used for this: it moves only its own spinner, never the content, so top overscroll and refresh would be two
 * unrelated effects. Here one gesture drives both: the pull moves the content, and pulling past the threshold starts a refresh.
 */

/** How far the content may be stretched at most, in px. */
export const STRETCH_LIMIT = 150;
/** The VISIBLE distance the content must be pulled down (px) before letting go starts a refresh. */
export const REFRESH_AT = 64;
/** Where the content rests, in px, while a refresh runs (the spinner sits in the gap above it). */
export const REFRESH_HOLD = 60;
/** The speed (px per ms) a flick must arrive at an end with to produce a small bounce. */
export const FLICK_MIN_SPEED = 0.8;
export const FLICK_MAX_BOUNCE = 36;

/** The rubber band: the first pixels follow the finger one to one, then it gets progressively harder and never passes `limit`. */
export function rubber(drag: number, limit: number = STRETCH_LIMIT): number {
  if (!(drag > 0)) return 0;
  return limit * (1 - Math.exp(-drag / limit));
}

/** The finger distance that produces `visible` px of stretch (the inverse of `rubber`). */
export function dragFor(visible: number, limit: number = STRETCH_LIMIT): number {
  if (!(visible > 0)) return 0;
  return -limit * Math.log(1 - Math.min(visible, limit * 0.999) / limit);
}

/** A flick that arrives at an end at this speed bounces by a small amount that grows with the speed. */
export function flickBounce(speed: number): number {
  if (!(speed >= FLICK_MIN_SPEED)) return 0;
  return Math.min(FLICK_MAX_BOUNCE, Math.round(8 + speed * 14));
}

/** Runs `work`, but never waits longer than `ms`: a refresh that hangs must not leave a spinner on screen for ever. */
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<'done' | 'timeout' | 'failed'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((res) => {
    timer = setTimeout(() => res('timeout'), ms);
  });
  try {
    return await Promise.race([work.then(() => 'done' as const), timeout]);
  } catch {
    return 'failed';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type Edge = 'top' | 'bottom';

/**
 * The decisions of one scrolling page. Feed it what the page reports (scroll offsets, touches) and it says what to draw:
 *   - `capture(dx, dy)`: should the elastic gesture take this drag over? Only a mostly-vertical drag that pushes OUT past an end: down at the top,
 *     up at the bottom (a page shorter than the screen has both). Scrolling inside the page, sideways swipes, taps and press-and-holds are left alone.
 *   - `move(dy)`: the signed stretch to show (positive = down, negative = up) and whether the refresh threshold has been reached.
 *   - `release()`: `refresh` when a pull that began at the top passed the threshold, otherwise `settle`. The bottom never refreshes.
 *   - `scroll(y, t, maxY)`: a flick that reaches an end at speed returns a small bounce.
 */
export class ElasticMachine {
  private offsetY = 0;
  private maxY = 0;
  private lastY = 0;
  private lastT = 0;
  private speed = 0;
  private touching = false;
  private edge: Edge | null = null;
  private base = 0;
  private atTopAtStart = false;
  private offsetAtStart = 0;
  private armed = false;
  running = false;

  /** A scroll event: the offset, a timestamp in ms and the largest possible offset. Returns a bounce (signed px) when a flick hit an end. */
  scroll(y: number, t: number, maxY: number): { bounce: number } | null {
    const dt = t - this.lastT;
    if (dt > 0 && dt < 120) this.speed = (y - this.lastY) / dt;
    else this.speed = 0;
    const prevY = this.lastY;
    this.offsetY = y;
    this.maxY = maxY;
    this.lastY = y;
    this.lastT = t;
    if (this.touching || this.edge) return null;
    if (y <= 0.5 && prevY > 0.5 && this.speed < 0) {
      const b = flickBounce(-this.speed);
      return b > 0 ? { bounce: b } : null;
    }
    if (maxY > 0 && y >= maxY - 0.5 && prevY < maxY - 0.5 && this.speed > 0) {
      const b = flickBounce(this.speed);
      return b > 0 ? { bounce: -b } : null;
    }
    return null;
  }

  touchStart(): void {
    this.touching = true;
    this.offsetAtStart = this.offsetY;
  }
  touchEnd(): void {
    this.touching = false;
  }

  /** Should the elastic gesture take over this drag (dx, dy in px since the touch started)? */
  capture(dx: number, dy: number): Edge | null {
    if (this.running) return null;
    if (Math.abs(dy) < 3 || Math.abs(dy) < Math.abs(dx) * 1.3) return null;
    const atTop = this.offsetY <= 0.5;
    const atBottom = this.offsetY >= this.maxY - 0.5;
    let edge: Edge | null = null;
    if (dy > 0 && atTop) edge = 'top';
    else if (dy < 0 && atBottom) edge = 'bottom';
    if (!edge) return null;
    this.edge = edge;
    this.base = dy; // the stretch counts from where the end was reached
    this.atTopAtStart = edge === 'top' && this.offsetAtStart <= 0.5; // the page was already at the top when the finger landed
    this.armed = false;
    return edge;
  }

  move(dy: number): { stretch: number; armed: boolean; crossed: boolean } {
    if (!this.edge) return { stretch: 0, armed: false, crossed: false };
    const d = this.edge === 'top' ? dy - this.base : this.base - dy;
    const v = rubber(Math.max(0, d));
    const armed = this.edge === 'top' && this.atTopAtStart && v >= REFRESH_AT;
    const crossed = armed !== this.armed;
    this.armed = armed;
    return { stretch: this.edge === 'top' ? v : -v, armed, crossed };
  }

  release(): { action: 'refresh' | 'settle' } {
    const refresh = this.edge === 'top' && this.armed;
    this.edge = null;
    this.armed = false;
    return { action: refresh ? 'refresh' : 'settle' };
  }

  /** The gesture was taken away (a system gesture, another responder): never refresh from it. */
  cancel(): void {
    this.edge = null;
    this.armed = false;
  }

  get active(): boolean {
    return this.edge !== null;
  }
}
