export type TripTab = 'overview' | 'members' | 'plan' | 'about';
export const TAB_OPTIONS = [
  { value: 'overview', label: 'Overview' },
  { value: 'members', label: 'Members' },
  { value: 'plan', label: 'Plan' },
  { value: 'about', label: 'About' },
] as const;
/** The tab named in the address (?tab=members), or Overview. An unknown or missing value never breaks the screen. */
export function parseTab(v: string | undefined): TripTab {
  return v === 'members' || v === 'plan' || v === 'about' ? v : 'overview';
}
