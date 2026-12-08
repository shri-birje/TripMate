import { UNCATEGORIZED_KEY } from '@tripmate/core';
import { chartPalette } from '../../theme/tokens';
import type { Scheme } from '../../theme/scheme';
import type { IconName } from '../../components/Icon';

/** One colour per category, shared by the bars and the donut so a category always looks the same. The last entry is the neutral grey for Uncategorized. */
export const CHART_PALETTE: Record<Scheme, readonly string[]> = { light: chartPalette('light'), dark: chartPalette('dark') };

export function categoryColor(key: string, colorIndex: number, scheme: Scheme): string {
  const palette = CHART_PALETTE[scheme];
  if (key === UNCATEGORIZED_KEY) return palette[palette.length - 1]!;
  return palette[colorIndex % (palette.length - 1)]!; // the last colour is reserved for Uncategorized
}

const ICONS: Record<string, IconName> = {
  bus: 'bus',
  bed: 'bed',
  utensils: 'utensils',
  'shopping-bag': 'bag',
  ticket: 'ticket',
  fuel: 'fuel',
  dots: 'dots',
};

/** The drawn icon for a category's stored icon name. Unknown names and "no category" use the tag icon. */
export function categoryIconName(icon: string | null | undefined): IconName {
  return (icon ? ICONS[icon] : undefined) ?? 'tag';
}
