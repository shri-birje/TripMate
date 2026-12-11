import { describe, expect, it } from 'vitest';
import { DOUBLE_TAP_SCALE, MAX_SCALE, MIN_SCALE, clampPan, clampScale, distance, doubleTapScale, isTap, pinchScale, wheelScale } from './zoomMath';

describe('zoom maths', () => {
  it('limits the scale to 1x to 4x and survives bad numbers', () => {
    expect(clampScale(0.2)).toBe(MIN_SCALE);
    expect(clampScale(9)).toBe(MAX_SCALE);
    expect(clampScale(2)).toBe(2);
    expect(clampScale(Number.NaN)).toBe(MIN_SCALE);
  });
  it('measures the distance between two fingers', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
  it('pinching apart zooms in and together zooms out, from where the fingers landed', () => {
    expect(pinchScale(1, 100, 200)).toBe(2);
    expect(pinchScale(2, 100, 150)).toBe(3);
    expect(pinchScale(2, 100, 25)).toBe(MIN_SCALE); // cannot go below 1x
    expect(pinchScale(3, 100, 400)).toBe(MAX_SCALE);
    expect(pinchScale(2, 0, 80)).toBe(2); // no usable start distance: unchanged
  });
  it('lets a zoomed picture be dragged only to its own edge', () => {
    expect(clampPan(500, -500, 2, 400, 800)).toEqual({ x: 200, y: -400 });
    expect(clampPan(10, 10, 1, 400, 800)).toEqual({ x: 0, y: 0 }); // not zoomed: nothing to drag
    expect(clampPan(-50, 30, 3, 400, 800)).toEqual({ x: -50, y: 30 });
  });
  it('a double tap zooms in, and back out when already zoomed', () => {
    expect(doubleTapScale(1)).toBe(DOUBLE_TAP_SCALE);
    expect(doubleTapScale(2.5)).toBe(1);
    expect(doubleTapScale(1.02)).toBe(DOUBLE_TAP_SCALE);
  });
  it('tells a tap from a drag', () => {
    expect(isTap(3, 120)).toBe(true);
    expect(isTap(30, 120)).toBe(false);
    expect(isTap(3, 600)).toBe(false);
  });
  it('wheel zoom steps 10 percent and stays in range', () => {
    expect(wheelScale(1, -100)).toBeCloseTo(1.1);
    expect(wheelScale(1, 100)).toBe(1);
    expect(wheelScale(MAX_SCALE, -100)).toBe(MAX_SCALE);
  });
});
