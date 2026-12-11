import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/**
 * Web-only document shell. It declares the two bundled, open-licence (SIL OFL) font families used by the website so there is no request to a font
 * service: Inter (interface and money) and Fraunces (the TripMate wordmark and the landing-page display headings). Files live in public/fonts with their
 * licences. `font-display: swap` shows text at once in the system sans while the (small) files load. Phones use the platform fonts.
 */
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

const face = (family: string, weight: number, file: string, range: string) =>
  `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(/fonts/${file}.woff2) format('woff2');unicode-range:${range}}`;

const CSS = [
  ...[400, 500, 600, 700].flatMap((w) => [face('Inter', w, `inter-latin-${w}-normal`, LATIN), face('Inter', w, `inter-latin-ext-${w}-normal`, LATIN_EXT)]),
  ...[600, 700].map((w) => face('Fraunces', w, `fraunces-latin-${w}-normal`, LATIN)),
  'html{-webkit-text-size-adjust:100%;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased}',
  'a:focus-visible,button:focus-visible,[role=button]:focus-visible,[role=link]:focus-visible,[role=tab]:focus-visible,input:focus-visible,[tabindex]:focus-visible{outline:2px solid #1F8F86;outline-offset:2px;border-radius:6px}',
  '@media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}',
].join('\n');

/**
 * Runs before first paint: reads the saved appearance (same key as theme/scheme.ts) and sets data-theme + the page background so there is
 * no flash. Missing or invalid = Light. Only the retired "system" value from an older version follows prefers-color-scheme (once: the React
 * ThemeProvider then saves it as an explicit Light or Dark). Backgrounds match tokens.ts (light #F5F4EF, dark #121212).
 */
const THEME_SCRIPT = `(function(){try{var p=null;try{p=localStorage.getItem('tripmate.theme-preference')}catch(e){}
var d=p==='dark'||(p==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);
var t=d?'dark':'light',h=document.documentElement;h.setAttribute('data-theme',t);h.style.colorScheme=t;h.style.backgroundColor=d?'#121212':'#F5F4EF'}catch(e){}})();`;

const DESCRIPTION =
  'Track travel expenses, split costs, manage trip budgets and understand your spending in one place, for solo and group trips. TripMate records who owes whom; it never moves money.';
const SHARE_TITLE = 'TripMate: travel together, keep expenses simple';
const SHARE_DESCRIPTION = 'Track travel expenses, split costs, manage budgets and understand your spending in one place. TripMate never moves money.';

export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
        {/* Same title and description as public/index.html (the template `output: single` uses). No og:url or canonical: there is no production address yet. */}
        <title>TripMate: travel expenses, shared costs and trip budgets</title>
        <meta name="description" content={DESCRIPTION} />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F5F4EF" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#121212" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="TripMate" />
        <meta property="og:title" content={SHARE_TITLE} />
        <meta property="og:description" content={SHARE_DESCRIPTION} />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content={SHARE_TITLE} />
        <meta name="twitter:description" content={SHARE_DESCRIPTION} />
        <link rel="preload" href="/fonts/inter-latin-400-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/inter-latin-600-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
