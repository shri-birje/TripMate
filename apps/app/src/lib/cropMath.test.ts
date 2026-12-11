import { describe, expect, it } from 'vitest';
import { baseScale, clampCrop, cropRect, displaySize, withZoom } from './cropMath';

const frameSq = { w: 300, h: 300 };
const wide = { w: 320, h: 180 };

describe('crop math', () => {
  it('covers the frame at zoom 1 for landscape, portrait and square sources', () => {
    for (const img of [{ w: 4000, h: 3000 }, { w: 3000, h: 4000 }, { w: 1000, h: 1000 }]) {
      const d = displaySize(img, frameSq, 1);
      expect(d.w).toBeGreaterThanOrEqual(frameSq.w - 1e-6);
      expect(d.h).toBeGreaterThanOrEqual(frameSq.h - 1e-6);
      expect(Math.min(d.w, d.h)).toBeCloseTo(300, 6);
    }
    expect(baseScale({ w: 1000, h: 1000 }, wide)).toBeCloseTo(0.32, 6);
  });

  it('centred, un-zoomed square crop of a landscape photo is the middle square', () => {
    expect(cropRect({ zoom: 1, ox: 0, oy: 0 }, { w: 4000, h: 3000 }, frameSq)).toEqual({ originX: 500, originY: 0, width: 3000, height: 3000 });
  });

  it('a 2x zoom halves the visible area', () => {
    expect(cropRect({ zoom: 2, ox: 0, oy: 0 }, { w: 4000, h: 3000 }, frameSq)).toEqual({ originX: 1250, originY: 750, width: 1500, height: 1500 });
  });

  it('dragging right shows more of the left of the picture, and never beyond its edge (no blank area)', () => {
    const img = { w: 4000, h: 3000 };
    const r = cropRect({ zoom: 1, ox: 25, oy: 0 }, img, frameSq); // 25 px right = 250 source px
    expect(r.originX).toBe(250); // 500 - 25/0.1
    const far = cropRect({ zoom: 1, ox: 99999, oy: 99999 }, img, frameSq);
    expect(far.originX).toBe(0);
    expect(far.originY).toBe(0);
    const c = clampCrop({ zoom: 1, ox: 99999, oy: -99999 }, img, frameSq);
    expect(c.oy).toBeCloseTo(0, 9); // a landscape photo at zoom 1 fills the frame vertically exactly: no vertical drag
    expect(c.ox).toBe(50);
  });

  it('wide cover frame on a portrait photo shows a horizontal band and can be moved up and down', () => {
    const img = { w: 3000, h: 4000 };
    const mid = cropRect({ zoom: 1, ox: 0, oy: 0 }, img, wide);
    expect(mid.width).toBe(3000);
    expect(mid.height).toBe(Math.round(3000 * 180 / 320));
    expect(mid.originY).toBe(Math.round((4000 - mid.height) / 2));
    const top = cropRect({ zoom: 1, ox: 0, oy: 99999 }, img, wide);
    expect(top.originY).toBe(0);
  });

  it('the crop rectangle always stays inside the picture, for any zoom and offset', () => {
    const imgs = [{ w: 4000, h: 3000 }, { w: 640, h: 480 }, { w: 2000, h: 5000 }, { w: 300, h: 300 }];
    for (const img of imgs) for (const frame of [frameSq, wide]) for (const zoom of [0.2, 1, 1.7, 4, 9]) for (const o of [-1e6, -37, 0, 41, 1e6]) {
      const r = cropRect({ zoom, ox: o, oy: -o }, img, frame);
      expect(r.originX).toBeGreaterThanOrEqual(0);
      expect(r.originY).toBeGreaterThanOrEqual(0);
      expect(r.originX + r.width).toBeLessThanOrEqual(img.w);
      expect(r.originY + r.height).toBeLessThanOrEqual(img.h);
      expect(r.width).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
    }
  });

  it('the crop keeps the frame aspect ratio', () => {
    const r = cropRect({ zoom: 1.5, ox: 10, oy: 4 }, { w: 4032, h: 3024 }, wide);
    expect(r.width / r.height).toBeCloseTo(320 / 180, 1);
  });

  it('zooming about the centre keeps the picture covering the frame and survives junk numbers', () => {
    const img = { w: 4000, h: 3000 };
    const z = withZoom({ zoom: 3, ox: 120, oy: 120 }, 1, img, frameSq);
    expect(z).toEqual(clampCrop(z, img, frameSq));
    expect(clampCrop({ zoom: Number.NaN, ox: Number.NaN, oy: Infinity }, img, frameSq)).toEqual({ zoom: 1, ox: 0, oy: 0 });
  });
});
