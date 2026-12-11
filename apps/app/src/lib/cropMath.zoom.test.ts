import { describe, expect, it } from 'vitest';
import { baseScale, clampCrop, cropRect, displaySize, zoomAround } from './cropMath';

const img = { w: 4000, h: 3000 };
const frame = { w: 320, h: 180 };
// where, in frame pixels from the centre, the picture point (u,v) (in picture pixels from the picture's centre) is drawn
const drawn = (s: { zoom: number; ox: number; oy: number }, u: number, v: number) => {
  const k = baseScale(img, frame) * s.zoom;
  return { x: s.ox + u * k, y: s.oy + v * k };
};

describe('zoomAround', () => {
  it('keeps the point under the fingers fixed while zooming in', () => {
    const start = { zoom: 1, ox: 0, oy: 0 };
    const p = { x: 60, y: 20 };
    const k0 = baseScale(img, frame);
    const u = (p.x - start.ox) / k0;
    const v = (p.y - start.oy) / k0;
    const next = zoomAround(start, 2.5, p, p, img, frame);
    const at = drawn(next, u, v);
    expect(at.x).toBeCloseTo(p.x, 3);
    expect(at.y).toBeCloseTo(p.y, 3);
  });
  it('a constant zoom is a plain drag', () => {
    const start = clampCrop({ zoom: 3, ox: 10, oy: 5 }, img, frame);
    const next = zoomAround(start, 3, { x: 0, y: 0 }, { x: 25, y: -8 }, img, frame);
    expect(next.ox).toBeCloseTo(35, 6);
    expect(next.oy).toBeCloseTo(-3, 6);
  });
  it('never leaves a blank area, however far it is dragged or zoomed out', () => {
    const start = { zoom: 4, ox: 0, oy: 0 };
    for (const [z, dx, dy] of [[1, 900, 900], [1.2, -900, 400], [4, 5000, -5000], [0.1, 0, 0]] as const) {
      const s = zoomAround(start, z, { x: 0, y: 0 }, { x: dx, y: dy }, img, frame);
      const d = displaySize(img, frame, s.zoom);
      expect(Math.abs(s.ox)).toBeLessThanOrEqual((d.w - frame.w) / 2 + 1e-6);
      expect(Math.abs(s.oy)).toBeLessThanOrEqual((d.h - frame.h) / 2 + 1e-6);
      const r = cropRect(s, img, frame);
      expect(r.originX).toBeGreaterThanOrEqual(0);
      expect(r.originX + r.width).toBeLessThanOrEqual(img.w);
      expect(r.originY + r.height).toBeLessThanOrEqual(img.h);
    }
  });
  it('zooming back to 1 keeps the picture inside its bounds', () => {
    const s = zoomAround({ zoom: 3, ox: 120, oy: 40 }, 1, { x: 10, y: 10 }, { x: 10, y: 10 }, img, frame);
    expect(s.zoom).toBe(1);
    expect(s.ox).toBeCloseTo(0, 6);
    expect(Math.abs(s.oy)).toBeLessThanOrEqual(30 + 1e-6);
  });
});
