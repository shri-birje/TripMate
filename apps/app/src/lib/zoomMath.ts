/** The arithmetic of the image viewer's pinch, drag and double-tap zoom. Pure, so it is tested without a screen. */
export const MIN_SCALE = 1;
export const MAX_SCALE = 4;
export const DOUBLE_TAP_SCALE = 2.5;

export type Point = { x: number; y: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const clampScale = (s: number): number => (Number.isFinite(s) ? clamp(s, MIN_SCALE, MAX_SCALE) : MIN_SCALE);

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The new scale while two fingers move: the scale when they landed, times how much farther apart they are now. */
export function pinchScale(baseScale: number, startDistance: number, currentDistance: number): number {
  if (!(startDistance > 0) || !Number.isFinite(currentDistance)) return clampScale(baseScale);
  return clampScale((baseScale * currentDistance) / startDistance);
}

/** Keeps the zoomed picture covering the window: it can be dragged only as far as its own edge. */
export function clampPan(x: number, y: number, scale: number, viewW: number, viewH: number): Point {
  const maxX = Math.max(0, (viewW * scale - viewW) / 2);
  const maxY = Math.max(0, (viewH * scale - viewH) / 2);
  return { x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
}

/** A double tap zooms in, or back out when already zoomed. */
export const doubleTapScale = (current: number): number => (current > MIN_SCALE + 0.05 ? MIN_SCALE : DOUBLE_TAP_SCALE);

/** A touch that barely moved and was short is a tap, not a drag. */
export function isTap(movedPx: number, heldMs: number): boolean {
  return movedPx < 10 && heldMs < 280;
}

/** Mouse-wheel zoom on the website: scrolling up zooms in, down zooms out, 10 % a notch. */
export function wheelScale(current: number, deltaY: number): number {
  return clampScale(current * (deltaY < 0 ? 1.1 : 1 / 1.1));
}
