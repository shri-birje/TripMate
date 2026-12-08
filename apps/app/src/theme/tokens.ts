/**
 * Design tokens - "Evergreen" identity (approved visual direction). EVERY colour in the UI comes from here,
 * never typed inline, so switching theme changes the whole app in one place.
 *
  * Two complete palettes: Evergreen light (warm grey paper, white cards, evergreen actions) and Evergreen dark (neutral charcoal,
 * sage accent). Dark is never tinted green, teal or navy. Contrast was measured against the actual surfaces; see docs/DESIGN_SYSTEM.md.
 */
export interface ColorTokens {
  background: string; // screen background
  surface: string; // Surface 1: cards, inputs, tonal bands
  surface2: string; // Surface 2: emphasis panels, selected tonal fills
  border: string; // used only where a boundary is functionally needed (focus ring, input outline on error)
  textPrimary: string;
  textSecondary: string;
  primary: string; // fill of main actions and brand marks (buttons, the Create circle, status chips); pair with onPrimary
  primaryText: string; // primary-coloured TEXT, icons, indicators and focus rings (on dark, the forest-green fill is too dark for these)
  onPrimary: string; // text/icons on top of `primary`
  wood: string; // wood accent (decorative marks, upcoming badge fill)
  onWood: string; // text on `wood`
  sage: string; // soft accent
  ocean: string; // muted ocean accent
  statusOk: string; // success / settled
  statusWarn: string; // warning / pending
  statusError: string; // problems
  // Accessible companions for text that sits on a surface (see the note above).
  textSecondaryOnSurface: string;
  woodText: string;
  statusOkOnSurface: string;
  statusWarnOnSurface: string;
  statusErrorOnSurface: string;
}

export const lightColors: ColorTokens = {
  // "Evergreen" (approved direction): neutral warm-grey paper, true-white cards, deep evergreen for actions and brand.
  background: '#F5F4EF', // application background
  surface: '#FFFFFF', // primary cards, inputs
  surface2: '#E9EAE2', // secondary surface: segments, selected rows, chips, progress tracks
  border: '#DDDFD6', // borders and dividers
  textPrimary: '#242B26',
  textSecondary: '#626B62',
  primary: '#315A46', // primary buttons, brand mark
  primaryText: '#315A46', // evergreen as text/icons/focus rings
  onPrimary: '#FFFFFF',
  wood: '#8A6A3B', // muted warm accent (decorative marks, upcoming badge), used sparingly
  onWood: '#FFFFFF',
  sage: '#A9C4B2', // soft tint for selected states and chart fills
  ocean: '#4E7480', // muted blue-grey for charts
  statusOk: '#326846', // receivable / positive balance / settled (muted green)
  statusWarn: '#7F5A10', // pending / warning (accessible amber)
  statusError: '#A63D38', // owed / destructive (muted red)
  textSecondaryOnSurface: '#5F685F',
  woodText: '#7A5C30',
  statusOkOnSurface: '#2F6143',
  statusWarnOnSurface: '#7A5510',
  statusErrorOnSurface: '#A03833',
};

export const darkColors: ColorTokens = {
  // Neutral charcoal (not green-black, not navy). Evergreen is the button fill; the lighter sage is the accent and active navigation.
  background: '#121212',
  surface: '#1E1E1E', // primary cards
  surface2: '#292929', // secondary and elevated surfaces
  border: '#363636',
  textPrimary: '#F4F3F0',
  textSecondary: '#AEAEAE',
  primary: '#315A46', // primary buttons (same evergreen as light)
  primaryText: '#A0C3AC', // accent: active navigation, links, focus rings
  onPrimary: '#FFFFFF',
  wood: '#D9B08A', // muted warm accent
  onWood: '#1A1208',
  sage: '#A0C3AC',
  ocean: '#8DB3C2',
  statusOk: '#A0CBA9', // soft green
  statusWarn: '#E3B45C', // soft amber
  statusError: '#E6A39A', // soft coral-red
  textSecondaryOnSurface: '#AEAEAE',
  woodText: '#D9B08A',
  statusOkOnSurface: '#A0CBA9',
  statusWarnOnSurface: '#E3B45C',
  statusErrorOnSurface: '#E6A39A',
};

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;
/** md = controls (10), lg = cards (14), xl = large website panels (22). Restrained: nothing is pill-round except chips and avatars. */
export const radius = { md: 10, lg: 14, xl: 22 } as const;
export const fontSize = { small: 13, body: 16, heading: 18, title: 28 } as const;

/** Motion: durations in ms (approved directions). With reduced motion on they become 0 (see `motion.ts`). */
export const motion = { tab: 220, split: 180, screen: 200, nav: 160, press: 90 } as const;

/**
 * Elevation. Light theme: a soft, warm, low shadow on lifted surfaces (photo cards, the navigation bar). Dark theme: no shadow (it would not show),
 * a hairline of `border` is used instead. Components call `elevation(scheme, level)` and spread the result into a style.
 */
export function elevation(scheme: 'light' | 'dark', level: 1 | 2 = 1): Record<string, unknown> {
  if (scheme === 'dark') return { borderWidth: 1, borderColor: '#2C2C2C' };
  return level === 1
    ? { shadowColor: '#3B3320', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 }
    : { shadowColor: '#3B3320', shadowOpacity: 0.16, shadowRadius: 22, shadowOffset: { width: 0, height: 10 }, elevation: 5 };
}

/** Text and chips that sit ON a photograph. Always paired with the photo scrim, so contrast holds on any picture in both themes. */
export const onPhoto = { text: '#FFFFFF', textSoft: 'rgba(255,255,255,0.88)', chipBg: 'rgba(18,24,18,0.62)', scrim: [0, 0.16, 0.34, 0.58, 0.78] as const };

/** Icon sizes (one scale for the whole app) and layout breakpoints (kept in step with `useLayoutMode`). */
export const iconSize = { sm: 18, md: 22, lg: 28 } as const;
export const breakpoints = { tablet: 700, desktop: 1024 } as const;

/**
 * Categorical chart palette (7 hues + a neutral grey for "no category"). Hues follow the Okabe-Ito idea (blue / orange / teal / amber /
 * purple / green / rose) so they stay apart for the common colour-vision differences, tuned to Lagoon, and every entry is at least 3:1
 * against the card in its own theme. Charts must still label every mark with text (name, amount, percent); colour is never the only cue.
 */
export function chartPalette(scheme: 'light' | 'dark'): readonly string[] {
  return scheme === 'dark'
    ? ['#8DB3C2', '#D9B08A', '#A0C3AC', '#E3B45C', '#B7A4C9', '#9FB98A', '#E6A39A', '#9A9A9A']
    : ['#315A46', '#4E7480', '#8A6A3B', '#7F5A10', '#6E5A80', '#5F7D4E', '#A63D38', '#6F6F6F'];
}
