import { describe, expect, it } from 'vitest';
import { DEFAULT_REFRESH_ZONE, STRETCH_LIMIT, edgeOfDrag, mayRefresh, rubber } from './elastic';

describe('rubber', () => {
  it('is zero for no or backwards drag, follows the finger at first and never passes the limit', () => {
    expect(rubber(0)).toBe(0);
    expect(rubber(-20)).toBe(0);
    expect(rubber(10)).toBeGreaterThan(9);
    expect(rubber(10)).toBeLessThanOrEqual(10);
    expect(rubber(100000)).toBeLessThanOrEqual(STRETCH_LIMIT);
    expect(rubber(200)).toBeGreaterThan(rubber(100));
  });
});

describe('edgeOfDrag', () => {
  const at = (dy: number, offsetY: number, maxOffsetY = 500, dx = 0) => edgeOfDrag({ dx, dy, offsetY, maxOffsetY });
  it('pulling down at the top and pushing up at the bottom are edges', () => {
    expect(at(30, 0)).toBe('top');
    expect(at(-30, 500)).toBe('bottom');
  });
  it('scrolling in the middle, tiny movements and sideways drags are not', () => {
    expect(at(30, 120)).toBeNull();
    expect(at(-30, 120)).toBeNull();
    expect(at(5, 0)).toBeNull();
    expect(at(30, 0, 500, 60)).toBeNull();
  });
  it('a page that fits on the screen has both edges', () => {
    expect(at(30, 0, 0)).toBe('top');
    expect(at(-30, 0, 0)).toBe('bottom');
  });
});

describe('mayRefresh', () => {
  it('only a pull that began at the top, inside the zone, with a refresh available', () => {
    expect(mayRefresh({ startedAtTop: true, startY: 100, zone: DEFAULT_REFRESH_ZONE, hasRefresh: true })).toBe(true);
    expect(mayRefresh({ startedAtTop: true, startY: 400, zone: DEFAULT_REFRESH_ZONE, hasRefresh: true })).toBe(false); // over the list
    expect(mayRefresh({ startedAtTop: false, startY: 100, zone: DEFAULT_REFRESH_ZONE, hasRefresh: true })).toBe(false); // scrolled up to the top mid-gesture
    expect(mayRefresh({ startedAtTop: true, startY: 100, zone: DEFAULT_REFRESH_ZONE, hasRefresh: false })).toBe(false);
  });
});
