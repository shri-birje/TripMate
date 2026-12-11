# TripMate design system (Batch 2, 2026-12-03)

Concept: **premium travel editorial meets a trustworthy money app.** Real scenic photography sits only where the app is about *places* (trip cards, trip header, landing, sign-in, onboarding). Everything that shows money stays plain, quiet and legible. One system for phone, tablet and website (Expo / React Native Web); no separate web implementation.

## Source of truth

| Concern | File |
|---|---|
| Colour roles (light and dark palettes), spacing, radius, type sizes, motion, elevation, on-photo colours, icon sizes, breakpoints | `apps/app/src/theme/tokens.ts` |
| Fonts (system only, no downloads) | `apps/app/src/theme/fonts.ts` |
| Text variants and tones (`AppText`), automatic accessible colour on surfaces | `components/AppText.tsx`, `components/Surface.tsx` |
| Cards, buttons, text fields, segments, tabs, banners, dialogs, navigation | `components/*` |
| Photographs and their fallback | `components/TripPhoto.tsx`, `lib/photoCatalog.ts`, `assets/photos/` |
| Credits and licences | `docs/PHOTO_CREDITS.md`, `assets/photos/credits.json` |

No screen types a colour literal for a role that exists in `tokens.ts` (existing rule, unchanged).

## Palette

Evergreen (approved). Light: background `#F5F4EF`, surface `#FFFFFF`, surface2 `#E9EAE2`, border `#DDDFD6`, primary `#315A46`; status ok `#326846`, warn `#7F5A10`, error `#A63D38`.
Dark: neutral `#121212` / `#1E1E1E` / `#292929` / `#363636`, primary fill `#315A46` with `#A0C3AC` text and indicators, lifted status colours (`#A0CBA9`, `#E3B45C`, `#E6A39A`). Each text colour that sits on a card has an `…OnSurface` companion that meets 4.5:1. Charts use a muted Evergreen-coordinated palette. Radii are 10 / 14 / 22.

## Appearance (Light / Dark / System)

Settings offers two radio options: **Light** and **Dark** (44 px targets, labelled, selected = filled chip plus bold text and `aria-checked`). There is no System option (ADR-086). First launch is Light. The choice is kept on the device (`tripmate.theme-preference`, `light|dark`) and saved to `profiles.theme_preference`; the column still tolerates a legacy `system`, which is read as the device's current scheme once and then rewritten as an explicit `dark`/`light`. A device choice always wins; an account value of `light` is not adopted onto a device with no choice (it cannot be told from a real pick), `dark` is. Web first paint: `apps/app/public/index.html` and `+html.tsx` carry an inline script that sets `data-theme` and the background before React loads. Native: `userInterfaceStyle` is `automatic` in `app.json` so the OS dark setting is not hidden from the app's own Light/Dark toggle; the app still only offers Light and Dark.

## Typography

Inter on web (bundled woff2) and the platform sans on native for all UI and money; Fraunces display only for the wordmark and the landing page. Headings are semibold (title 24/600, heading 17/600, eyebrow 600). Money and bare numbers use tabular figures. Amounts never rely on colour alone (always paired with the words Owes / Is owed / Settled).

## Surfaces, elevation, photography

Cards are tonal blocks (radius 18). A lifted photo card gets `elevation()`: a soft warm shadow in light, a hairline in dark. Photographs are decoration: `aria-hidden`, a four-step scrim keeps white text legible on any picture, and if the image fails to load the earlier illustrated scene is shown instead, so nothing is ever blank. A photo is never presented as the trip's actual destination (see credits).

## Layout and motion

Breakpoints: phone below 700, tablet 700-1023, desktop 1024 and up (`lib/layout.ts`). Desktop keeps the side navigation and a centred reading width. Motion durations are in `tokens.motion` and become 0 with reduced motion; there is no animation library.

## Reserved for M9

Itinerary, polls, tasks and packing lists should reuse `Card`, `AppText`, `SlidingSegments`, `UnderlineTabs`, `TripPhoto` (day headers) and the status chips. Nothing of M9 is implemented.

## Dependency note (no change in Batch 2)

No UI dependency was added. `npx expo install --check` reports `expo` 58.0.25 (expected ~58.1.1), `expo-router` 58.0.31 (expected ~58.0.34) and `@expo/metro-runtime` 58.0.17 (expected ~58.0.18). They are untouched and should be reviewed together at the Android-build preparation stage, with their own approval and a full regression.

## Money typography

`AppText` switches a heading or title that holds a money amount (or a bare number) from the editorial serif to the sans with tabular lining figures, in one place, so every amount in the app is even and legible without per-screen edits.

## Currencies

The app offers a catalogue of 27 currencies (`packages/core/src/currency.ts`). That catalogue is enforced only in app and core validation: the database columns `trips.currency` and `profiles.preferred_currency` are `char(3)` with a `^[A-Z]{3}$` check, so SQL does not restrict them to the catalogue (see the private development notes, "Server-side validation gap"). Edit Trip shows the currency read-only with the text "Trip currency is set when the trip is created."

## Logo and app icon

The mark is a rounded suitcase (trip) carrying a location pin (planning), with a small checklist card (tasks) and a donut chart (expenses) as secondary shapes. Colours: evergreen suitcase gradient (`#5E9B7D` to `#315A46`), teal and aqua accents, a soft amber pin and chart wedge as the only warm accent, on a deep evergreen-navy background (`#16342A` to `#0E1C2A`; Android adaptive icon colour `#10241D`).

| File | Use |
| --- | --- |
| `apps/app/assets/icon.png` | 1024 px launcher/store icon, full-bleed square (platforms round it) |
| `apps/app/assets/android-icon-foreground.png`, `-background.png`, `-monochrome.png` | Android adaptive icon layers (artwork inside the central safe zone; monochrome is a single-colour silhouette for themed icons) |
| `apps/app/assets/favicon.png`, `apps/app/public/apple-touch-icon.png` | Web favicon (48 px) and iOS home-screen icon (180 px) |
| `apps/app/assets/brand/mark-64.png`, `mark-128.png`, `mark-192.png` | Simplified suitcase-and-pin mark used by `Brand` / `BrandMark` next to the wordmark |

Vector sources live in `apps/app/assets/brand/*.svg`. Regenerate every PNG with `node scripts/render-brand-assets.mjs` (uses playwright-core and Microsoft Edge). Edit the SVG geometry in that script, not the PNGs.
