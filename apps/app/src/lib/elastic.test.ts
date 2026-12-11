import { describe, expect, it, vi } from 'vitest';
import { ElasticMachine, FLICK_MAX_BOUNCE, REFRESH_AT, STRETCH_LIMIT, dragFor, flickBounce, rubber, settleWithin } from './elastic';

describe('rubber band', () => {
  it('follows the finger at first, grows harder, and never passes the limit', () => {
    expect(rubber(0)).toBe(0);
    expect(rubber(-20)).toBe(0);
    expect(rubber(10)).toBeGreaterThan(9.6);
    expect(rubber(100000)).toBeLessThanOrEqual(STRETCH_LIMIT);
    // resistance only ever increases: each extra 40 px of finger moves the content less than the 40 before
    const steps = [0, 40, 80, 120, 160, 200, 240].map((d) => rubber(d));
    for (let i = 2; i < steps.length; i++) expect(steps[i]! - steps[i - 1]!).toBeLessThan(steps[i - 1]! - steps[i - 2]!);
  });
  it('dragFor inverts it', () => {
    for (const v of [10, 40, REFRESH_AT, 100]) expect(rubber(dragFor(v))).toBeCloseTo(v, 6);
    expect(dragFor(0)).toBe(0);
  });
  it('the refresh threshold is a modest pull (well under 100 px of finger)', () => {
    expect(dragFor(REFRESH_AT)).toBeLessThan(100);
    expect(dragFor(REFRESH_AT)).toBeGreaterThan(REFRESH_AT); // some resistance
  });
});

describe('flick bounce', () => {
  it('only a fast arrival bounces, by a small amount that grows with the speed and is capped', () => {
    expect(flickBounce(0.3)).toBe(0);
    expect(flickBounce(1)).toBeGreaterThan(0);
    expect(flickBounce(2)).toBeGreaterThan(flickBounce(1));
    expect(flickBounce(50)).toBe(FLICK_MAX_BOUNCE);
  });
});

/** A page 2000 px tall in a 800 px window: offsets 0..1200. */
const page = (offset = 0) => {
  const m = new ElasticMachine();
  m.scroll(offset, 0, 1200);
  return m;
};

describe('capturing a drag', () => {
  it('takes over a downward drag at the top and an upward drag at the bottom', () => {
    expect(page(0).capture(0, 10)).toBe('top');
    expect(page(1200).capture(0, -10)).toBe('bottom');
  });
  it('leaves scrolling in the middle, scrolling away from an end, tiny movements and sideways swipes alone', () => {
    expect(page(300).capture(0, 30)).toBeNull();
    expect(page(300).capture(0, -30)).toBeNull();
    expect(page(0).capture(0, -30)).toBeNull(); // scrolling down from the top
    expect(page(1200).capture(0, 30)).toBeNull(); // scrolling up from the bottom
    expect(page(0).capture(0, 2)).toBeNull();
    expect(page(0).capture(60, 30)).toBeNull();
  });
  it('a page shorter than the window has both ends', () => {
    const m = new ElasticMachine();
    m.scroll(0, 0, 0);
    expect(m.capture(0, 10)).toBe('top');
    const n = new ElasticMachine();
    n.scroll(0, 0, 0);
    expect(n.capture(0, -10)).toBe('bottom');
  });
  it('captures early (3 px) so the first movement is not lost', () => {
    expect(page(0).capture(0, 3)).toBe('top');
  });
});

describe('pulling down and refreshing', () => {
  const pullTo = (m: ElasticMachine, finger: number) => {
    m.touchStart();
    m.capture(0, 4);
    return m.move(4 + finger);
  };
  it('moves with the finger, gently resisting more and more', () => {
    const m = page(0);
    const a = pullTo(m, 20);
    const b = m.move(4 + 120);
    expect(a.stretch).toBeGreaterThan(15);
    expect(b.stretch).toBeGreaterThan(a.stretch);
    expect(b.stretch).toBeLessThan(120);
  });
  it('reaching the threshold arms the refresh once, and going back disarms it', () => {
    const m = page(0);
    m.touchStart();
    m.capture(0, 4);
    expect(m.move(4 + 40).armed).toBe(false);
    const up = m.move(4 + 140);
    expect(up.armed).toBe(true);
    expect(up.crossed).toBe(true);
    expect(m.move(4 + 160).crossed).toBe(false);
    const back = m.move(4 + 40);
    expect(back.armed).toBe(false);
    expect(back.crossed).toBe(true);
  });
  it('letting go past the threshold refreshes; before it, it only springs back', () => {
    const far = page(0);
    pullTo(far, 140);
    expect(far.release()).toEqual({ action: 'refresh' });
    const near = page(0);
    pullTo(near, 40);
    expect(near.release()).toEqual({ action: 'settle' });
  });
  it('a drag that began while the page was still scrolling up to the top does not refresh', () => {
    const m = new ElasticMachine();
    m.scroll(300, 0, 1200);
    m.touchStart(); // finger lands mid-page
    m.scroll(0, 50, 1200); // scrolled up to the top under the finger
    expect(m.capture(0, 10)).toBe('top');
    m.move(10 + 200);
    expect(m.release()).toEqual({ action: 'settle' });
  });
  it('is not captured again while a refresh is running, and a cancelled gesture never refreshes', () => {
    const m = page(0);
    m.running = true;
    expect(m.capture(0, 10)).toBeNull();
    const c = page(0);
    pullTo(c, 200);
    c.cancel();
    expect(c.release()).toEqual({ action: 'settle' });
  });
});

describe('the bottom', () => {
  it('stretches upward and never refreshes, however far it is pushed', () => {
    const m = page(1200);
    m.touchStart();
    expect(m.capture(0, -4)).toBe('bottom');
    const r = m.move(-4 - 300);
    expect(r.stretch).toBeLessThan(-40);
    expect(r.stretch).toBeGreaterThanOrEqual(-STRETCH_LIMIT);
    expect(r.armed).toBe(false);
    expect(m.release()).toEqual({ action: 'settle' });
  });
});

describe('flicks', () => {
  it('a fast scroll that arrives at the top bounces downward, at the bottom upward', () => {
    const top = new ElasticMachine();
    top.scroll(400, 0, 1200);
    top.scroll(150, 16, 1200); // 15 px per ms
    expect(top.scroll(0, 32, 1200)?.bounce).toBeGreaterThan(0);
    const bottom = new ElasticMachine();
    bottom.scroll(800, 0, 1200);
    bottom.scroll(1050, 16, 1200);
    expect(bottom.scroll(1200, 32, 1200)?.bounce).toBeLessThan(0);
  });
  it('a slow arrival, or one with a finger on the screen, does not bounce', () => {
    const slow = new ElasticMachine();
    slow.scroll(10, 0, 1200);
    slow.scroll(5, 100, 1200);
    expect(slow.scroll(0, 200, 1200)).toBeNull();
    const held = new ElasticMachine();
    held.scroll(400, 0, 1200);
    held.touchStart();
    held.scroll(150, 16, 1200);
    expect(held.scroll(0, 32, 1200)).toBeNull();
  });
});

describe('settleWithin', () => {
  it('reports done, failed and timeout, and never waits longer than the limit', async () => {
    expect(await settleWithin(Promise.resolve(1), 1000)).toBe('done');
    expect(await settleWithin(Promise.reject(new Error('x')), 1000)).toBe('failed');
    vi.useFakeTimers();
    const p = settleWithin(new Promise(() => {}), 500);
    await vi.advanceTimersByTimeAsync(501);
    expect(await p).toBe('timeout');
    vi.useRealTimers();
  });
});
