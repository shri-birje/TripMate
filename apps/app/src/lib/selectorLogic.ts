/** Pure helpers for the horizontal selector: keyboard movement and scroll-into-view. */

/** Next index for a roving-tabindex key press, or null when the key is not handled. No wrap-around at the ends for Home/End; arrows wrap. */
export function nextIndexForKey(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The scroll offset that brings [x, x+width] fully into a view of viewW (centered), or null when it is already fully visible. */
export function scrollOffsetToReveal(x: number, width: number, viewW: number, scrollLeft: number, contentW: number, margin = 12): number | null {
  if (viewW <= 0) return null;
  if (x >= scrollLeft + margin && x + width <= scrollLeft + viewW - margin) return null;
  const max = Math.max(0, contentW - viewW);
  return Math.min(max, Math.max(0, x - (viewW - width) / 2));
}
