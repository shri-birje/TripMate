# Screenshots

The images in the README and on the landing page are screenshots of the running app with synthetic data (made-up people and trips; the sample cover is one of the credited scenery photographs). They live in `apps/app/assets/landing/<screen>-<light|dark>.jpg` and are generated, not drawn by hand.

Regenerate from the repository root (the browser suite uses a simulated Supabase and never contacts a real project):

```
SHOT_JPEG=1 UI_CHECK_COVER_IMAGE=apps/app/assets/photos/lake-1.jpg UI_ONLY=Z SHOT_ONLY=home,trip-details,expenses,balances,repayments,trip-insights,budget DESIGN_LABEL=landing npx tsx scripts/ui-check.ts
LANDING_SHOTS=<dir> UI_ONLY=PL npx tsx scripts/ui-check.ts     # the Plan picture
```
Output goes to `design-shots/landing/` (git-ignored); copy the files to `apps/app/assets/landing/` as `trips` (home), `trip` (trip-details), `insights` (trip-insights), and the others by name.
