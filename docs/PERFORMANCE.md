# Performance regression: root cause, fix, measurements

Measured with the PERF scenario of `scripts/ui-check.ts` (`UI_ONLY=PERF npx tsx scripts/ui-check.ts`): a signed-in account with **12 trips x 15 expenses** against the fake Supabase, in headless Chromium, counting every network request. **These are browser measurements, not phone measurements**; CPU, frame rate and heat on the physical Android must be confirmed with the manual checklist (section 7b).

## Root cause

1. Home's "waiting for you" summary (`HomeSummary` -> `useActionCountsAcrossTrips`) reads, for **every** trip, the trip details, the people, the repayments and the corrections: about **49 requests** for 12 trips. This pre-dates the regression and is correct (it must be complete; an incomplete total is never shown).
2. The previous release added a 30-second **live re-read** (ADR-088) that re-read **every mounted query**. On a phone, screens under the current one stay mounted, so each 30-second tick on a trip screen, and every pull-to-refresh, also re-fetched all of Home's per-trip data. Home alone, sitting idle, produced **156 requests every 5 minutes**.
3. Smaller contributors found and kept (not the cause): the Insights screen reads about 5 requests per trip when opened (pre-existing, one-off, 65 requests for 12 trips); the photo scrim used more gradient slices than at the earlier commit (cosmetic, left).

## Fix

* A refresh reads only the queries that belong to the screen being looked at (`liveScopePredicate` in `lib/liveSync.ts`): a trip screen reads that trip's data; Home reads the trip list. Pull-to-refresh uses the same scope.
* Home's per-trip count queries stay fresh for 2 minutes (they were refetched on every return to Home); any mutation still invalidates them at once.
* Kept from the earlier hardening: single-flight reads, skip while a save is in flight, failure back-off (60 s doubling to 300 s), a silent re-read (no skeletons, no image reloads), wake on foreground / reconnect / returning to the screen.
* Every Supabase request now ends within 30 s (120 s for photo transfers) instead of hanging (`lib/timeoutFetch.ts`).
* Signed avatar links are cached for 12 minutes and shared between components (previously every avatar mount asked for its own link).
* Realtime is **not** used: no correctness or security problem needs it. Animations were not added; the elastic stretch runs on `Animated` values without React renders and is switched off for reduced motion.

## Before / after (requests; 12 trips x 15 expenses)

| Screen | Load: before | Load: after | Idle per 300 s: before | Idle per 300 s: after |
|---|---|---|---|---|
| Home | 56 | 56 | **156** | **3** |
| Trip Details | 10 | 10 | 21 | 21 (its own data only, about 2 per 30 s tick) |
| Expenses | 12 | 12 | 21 | 21 (its own data only) |
| Insights | 65 | 65 | 0 | 0 |

Page cost during the idle window (browser): script time about +0.05 to +0.16 s over 5 minutes and zero extra layouts on every screen.

## Not changed, and why

* The load-time fan-out on Home (56) and Insights (65). Reducing it needs an aggregate database function for balances or action counts; that touches financial arithmetic and the "never show an incomplete total" rule, so it is a separate, reviewed change.
* Database indexes: the per-trip reads use the existing indexes (`expenses_trip_date_idx`, `repayments_trip_status_idx`, `trip_members_trip_status_idx`, ...); the audit found no missing index for the queries the app makes (see `PRODUCTION_READINESS.md`).
