# Regenerating the screenshots

Every picture in the README and on the website is a screenshot of the running app with synthetic data (made-up people and trips; the sample custom cover is one of the credited scenery photographs). Nothing is drawn by hand, so the pictures cannot drift from the real screens. All commands run from the repository root; the browser harness uses a fake Supabase and never contacts a real project.

| What | Command | Output |
|---|---|---|
| README phone screens (light and dark) | `UI_CHECK_COVER_IMAGE=apps/app/assets/photos/lake-1.jpg UI_ONLY=Z SHOT_ONLY=home,home-search,trip-cover,trip-details,trip-members,trip-about,expenses,balances,repayments,trip-insights DESIGN_LABEL=release npx tsx scripts/ui-check.ts` | `design-shots/release/` (git-ignored); copy the files you want to `docs/screenshots/` |
| Plan, itinerary, packing, tasks, polls | `UI_CHECK_PLAN_SHOTS=<dir> UI_ONLY=PL,PT npx tsx scripts/ui-check.ts` | `<dir>` and `ui-check-screenshots/` |
| Website phone previews | `SHOT_JPEG=1 UI_CHECK_COVER_IMAGE=... UI_ONLY=Z SHOT_ONLY=home,trip-details,expenses,balances,repayments,trip-insights,budget DESIGN_LABEL=landing npx tsx scripts/ui-check.ts`, plus `LANDING_SHOTS=<dir> UI_ONLY=PL` for the Plan picture | `apps/app/assets/landing/<screen>-<light|dark>.jpg` (home becomes `trips`, trip-details becomes `trip`, trip-insights becomes `insights`) |
