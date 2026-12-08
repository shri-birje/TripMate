/** Pure logic for the category picker: the option list, the grid size and keyboard movement. No React, so it is unit-tested. */

export const NONE_VALUE = '__none__';

export interface PickerItem {
  value: string;
  label: string;
  /** The stored category icon name; null for "None" and for a not-yet-chosen state. */
  icon: string | null;
}

export interface PickerCategory {
  key: string;
  name: string;
  icon?: string | null;
}

/** The options in display order: "None" first (when allowed), then the categories in the order given. Nothing is dropped or renamed. */
export function buildPickerItems(categories: readonly PickerCategory[], opts: { includeNone: boolean; noneLabel?: string }): PickerItem[] {
  const items: PickerItem[] = categories.map((c) => ({ value: c.key, label: c.name, icon: c.icon ?? null }));
  return opts.includeNone ? [{ value: NONE_VALUE, label: opts.noneLabel ?? 'None', icon: null }, ...items] : items;
}

/** Columns of the icon grid from the usable width: two on the narrowest phones (so "Accommodation" never breaks mid-word), three on a phone, four in a wider panel. */
export function gridColumns(panelWidth: number): number {
  return panelWidth < 330 ? 2 : panelWidth < 420 ? 3 : 4;
}

/** The sheet (bottom, full width) is used on narrow screens; wider screens get a centred panel. */
export function usesBottomSheet(windowWidth: number): boolean {
  return windowWidth < 640;
}

/** The index of the chosen option, or 0 when nothing (or something unknown) is chosen. */
export function initialIndex(items: readonly PickerItem[], value: string): number {
  const i = items.findIndex((it) => it.value === value);
  return i < 0 ? 0 : i;
}

/** Where focus goes after an arrow/Home/End key, or null when the key is not a movement key. Left/Right/Up/Down wrap around. */
export function nextIndex(current: number, key: string, count: number, cols: number): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  switch (key) {
    case 'ArrowRight':
      return current >= last ? 0 : current + 1;
    case 'ArrowLeft':
      return current <= 0 ? last : current - 1;
    case 'ArrowDown': {
      const n = current + cols;
      if (n <= last) return n;
      const col = current % cols;
      return col <= last ? col : 0; // wrap to the top of the same column
    }
    case 'ArrowUp': {
      const n = current - cols;
      if (n >= 0) return n;
      let r = current + Math.floor((last - current) / cols) * cols; // bottom-most item in this column
      if (r > last) r -= cols;
      return r;
    }
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/** The value to report for a pressed option: "None" means no category (null). */
export function valueForSelection(value: string): string | null {
  return value === NONE_VALUE ? null : value;
}
