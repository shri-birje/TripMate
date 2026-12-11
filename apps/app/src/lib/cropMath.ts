import { clampScale } from './zoomMath';

/**
 * The arithmetic of the photo crop editor (profile photo: square; trip cover: wide). Pure, so it is tested without a screen.
 *
 * Model: the picture is first scaled so it just COVERS the frame (`baseScale`), then magnified by `zoom` (1 to 4). `ox`/`oy` move the picture's
 * centre away from the frame's centre, in frame pixels. The offset is always clamped so no blank area can appear inside the frame.
 */
export interface Size { w: number; h: number }
export interface CropState { zoom: number; ox: number; oy: number }
export interface CropRect { originX: number; originY: number; width: number; height: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const baseScale = (img: Size, frame: Size): number => Math.max(frame.w / img.w, frame.h / img.h);

/** The picture's size on screen. */
export function displaySize(img: Size, frame: Size, zoom: number): Size {
  const s = baseScale(img, frame) * clampScale(zoom);
  return { w: img.w * s, h: img.h * s };
}

/** Keeps the zoomed picture covering the frame. */
export function clampCrop(state: CropState, img: Size, frame: Size): CropState {
  const zoom = clampScale(state.zoom);
  const d = displaySize(img, frame, zoom);
  const maxX = Math.max(0, (d.w - frame.w) / 2);
  const maxY = Math.max(0, (d.h - frame.h) / 2);
  return { zoom, ox: clamp(Number.isFinite(state.ox) ? state.ox : 0, -maxX, maxX), oy: clamp(Number.isFinite(state.oy) ? state.oy : 0, -maxY, maxY) };
}

/** The area of the ORIGINAL picture (in its own pixels) that the frame currently shows. Always inside the picture. */
export function cropRect(state: CropState, img: Size, frame: Size): CropRect {
  const c = clampCrop(state, img, frame);
  const s = baseScale(img, frame) * c.zoom;
  const width = Math.max(1, Math.min(img.w, Math.round(frame.w / s)));
  const height = Math.max(1, Math.min(img.h, Math.round(frame.h / s)));
  const originX = clamp(Math.round(img.w / 2 - c.ox / s - width / 2), 0, img.w - width);
  const originY = clamp(Math.round(img.h / 2 - c.oy / s - height / 2), 0, img.h - height);
  return { originX, originY, width, height };
}

/** Zooming about the frame centre keeps the picture covering the frame. */
export function withZoom(state: CropState, zoom: number, img: Size, frame: Size): CropState {
  const ratio = clampScale(zoom) / clampScale(state.zoom);
  return clampCrop({ zoom, ox: state.ox * ratio, oy: state.oy * ratio }, img, frame);
}

export const COVER_ASPECT = 16 / 9;
export const AVATAR_OUT = { w: 256, h: 256 } as const;
export const COVER_OUT = { w: 1280, h: 720 } as const;

export interface Point { x: number; y: number }

/**
 * Zoom (and move) so the picture point that was under `from` ends up under `to`. Points are in frame pixels measured from the frame's CENTRE.
 * With from = to it is a pure focal-point zoom (pinch about the fingers, double-tap about the tap); with a constant zoom it is a plain drag; with
 * both changing it is a pinch whose midpoint also moves. The result always covers the frame.
 */
export function zoomAround(start: CropState, zoom: number, from: Point, to: Point, img: Size, frame: Size): CropState {
  const z0 = clampScale(start.zoom);
  const z = clampScale(zoom);
  const qx = (from.x - start.ox) / z0;
  const qy = (from.y - start.oy) / z0;
  return clampCrop({ zoom: z, ox: to.x - qx * z, oy: to.y - qy * z }, img, frame);
}
