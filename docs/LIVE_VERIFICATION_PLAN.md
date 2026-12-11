# Controlled live verification plan (nothing in this file has been executed)

Status 2026-12-11: feature freeze. Local checkpoint committed (not pushed). No remote step below has been run; no migration has been applied to any project; the application environment configuration is unchanged.

## What the existing records say (checked, not assumed)

| Item | Finding |
|---|---|
| Primary project | Migrations #1-#26 are recorded as applied (by SQL Editor, so there is no migration-history table to read). #27-#30 are **not** applied. Confirm with the read-only preflight (step 1), never from memory. |
| December 7 backup | `D:\DevelopmentBackups\TripMate-2026-12-07-161439\`: a custom-format `pg_dump` (`tripmate-full.dump`, taken 2026-12-07 16:19 from PostgreSQL 17.12, schemas auth, storage, vault, public, 1,110 entries), `schema.sql`, a `storage\avatars` export, `backup-contents.txt` and `SHA256SUMS.txt`. **It is stale for this purpose:** it predates migrations #14-#30 as they now stand (planning, onboarding, destination place, covers, rate limits, deletion), every account, trip and photo created since, and has **no `trip-covers` bucket**. It is a historical restore point, not a pre-migration backup. |
| Recovery plan | `D:\DevelopmentBackups\TripMate-2026-12-07-161439-recovery-plan\` holds scripts 00-07 (configure, preflight, stage restore, verify, avatar upload, invitation invalidation, checksum update, index comparison) last edited 2026-12-08 00:35. The repository's documents do not record that a restore into the recovery project was ever **completed and verified**, so it must be treated as **unverified** until a fresh drill (step 4) passes. I did not read the configure script (it may hold project identifiers) and did not touch it. |
| Known restore limitations (from the script names and the dump contents) | Vault secrets (invitation links) are not portable between projects, so recovery invalidates invitations (script 05); Storage files are separate from the database dump and are re-uploaded (script 04); Auth passwords are included only if the auth schema is dumped; a free-tier project has no point-in-time recovery; sessions and signing keys differ. |
| Installed development APK | `apps/app/android/app/build/outputs/apk/debug/app-debug.apk`, built 2026-12-10 01:43, **after** the last edits of `app.json` (2026-12-09 23:57) and `package.json` (2026-12-10 00:00). Since then only JavaScript changed: no native dependency was added, `package.json` and `app.json` are unchanged (the lock file's two build-tool patch versions do not enter the APK). It was verified earlier to contain the haptics, image-picker and image-manipulator modules, and the new gesture code uses only React Native core. **Compatible; do not rebuild.** If any step changes `package.json`, `app.json` or a plugin, one consolidated rebuild is needed instead. |

## The sequence (stop at the first failed gate)

| # | Step | Where | Gate to pass |
|---|---|---|---|
| 1 | Confirm what is applied | primary, **read-only** | Paste `supabase/apply/M27_M30_1_PREFLIGHT_READONLY.sql` into the SQL Editor of the ORIGINAL project: every row `ok = true`, last row READY. It also proves #20-#26 are present and #27-#30 are absent. |
| 2 | Fresh backup of the latest state | primary, **read-only** | Database: `pg_dump -Fc` of schemas public, auth, storage, vault with the same tool/version as December 7 (or `supabase db dump`), run from your machine with the database URL you already hold. Storage: export **both** buckets (`avatars`, and `trip-covers` once it exists; before #27 only `avatars`). Record row counts of trips, members, expenses, repayments, profiles, invitations. Write `SHA256SUMS`. Keep it outside the repository (`D:\DevelopmentBackups\TripMate-<date>-pre-27-30\`). |
| 3 | Verify the backup | local | `pg_restore --list` reads the archive; checksums match; the dump's trip/expense/repayment counts equal step 2's. Note limits: invitations will not survive a restore; sessions do not carry over; no point-in-time recovery on the free tier. |
| 4 | Fresh restore drill | recovery/test project | Restore the step-2 backup into the **recovery project only** with the December 8 scripts, run its verify and index-comparison steps, and confirm balances reconcile. This is the first genuinely verified recovery; until it passes the backup is not trusted. |
| 5 | Prepare the isolated test environment | recovery/test project | After step 4, replace real people with synthetic accounts (`@example.test`) and data: sign-ups for three accounts (owner, member, stranger) and a trip set (empty, solo with data, solo with guest, shared, with pending items, with cover). Do not copy real accounts beyond what the restore already holds; remove or anonymise them if the drill restored real ones. |
| 6 | Apply #27-#30 on the test project | recovery/test project | Run the six files in order (`docs/M27_M30_MIGRATION_RUNBOOK.md`): preflight, #27, #28, #29, #30, verify: all `ok`, last row ALL GOOD. Re-run each RUN ONCE file once more to see the "already applied" refusal. Run Supabase Security Advisor and Performance Advisor (checklist in `docs/PRODUCTION_AUDIT.md`). |
| 7 | Genuine two-session concurrency tests | test project | Two real database sessions (two `psql` windows, or two browsers with two accounts). (a) Session A: `begin; select ... from trips where id = <trip> for update;` leave open; session B calls `delete_trip`: it must wait; then A commits an expense: B re-checks and refuses with `unsettled_balances` (or deletes if nothing changed). (b) B holds `delete_trip` mid-transaction (`begin; select * from delete_trip(...)` without commit) while A calls `create_expense`, `create_invite`, `request_to_join`, `add_guest_member`, `create_repayment`: each waits and then answers `trip_not_found` after B commits, never partial data. (c) A uploads a cover (share-locks the trip) while B deletes. (d) Two simultaneous `delete_trip` calls: one succeeds, one `trip_not_found`. (e) 21 deletions in an hour: the 21st is HTTP 429. (f) Delete a trip that used a two-administrator override reversal (the one foreign-key case local tests cannot reach). |
| 8 | Application checks against the test project | test project + browser | Trip deletion (every case in `FINAL_MANUAL_TEST_CHECKLIST.md` 7c), financial integrity (balances and Insights before/after on unrelated trips are identical), authorization (member, stranger, second admin), Storage (cover removed after commit; airplane-mode retry; another trip's cover and a profile photo untouched), rate limits (HTTP 429 messages), uploads quota with orphans. Point the web build at the test project **only through a separate, uncommitted environment file**; the existing configuration is not edited. |
| 9 | Primary project | primary | Only after 1-8 pass and you approve: take a **new** backup immediately before (step 2 again), run the six files in order, then the verify script, then step 8's checks on the primary with your own accounts. |
| 10 | Physical Android | phone | Section below, using the existing development APK over Wi-Fi Metro (port 8082, per the earlier note that `adb reverse` fails on your phone). |
| 11 | Deployment-readiness review | docs | Launch blockers below closed or explicitly accepted. |

## Physical-device checklist (consolidated from sections 7b and 7c of `FINAL_MANUAL_TEST_CHECKLIST.md`)

Do each in **Light and Dark**. Mark anything unexpected exactly as shown.

1. Speed: open Home, a trip, Expenses and Insights; smooth scrolling; Home on screen for a minute: no heat, no stutter.
2. Profile photo crop: pinch zooms about your fingers, drag moves, double tap zooms in and out, no gaps at the edges, no +/- buttons, Cancel/Done work, the saved photo matches the preview, Done never hangs (airplane mode before Done: a message within about a minute, old photo kept).
3. Cover photo crop: the same, with the wide frame.
4. Full-screen photo: pinch, double tap, drag a zoomed picture.
5. Overscroll: a short list stretches at both ends and springs back; nothing loads.
6. Pull to refresh (Home): only from the header, spending summary or tabs, past the threshold; spinner until done; filters and tabs preserved; scrolling never refreshes; pulling the trip list only stretches.
7. Long-press menu: right edge on the card's right edge; scrolling never opens it.
8. Cover edit: small icon bottom-right for admins of an active trip only; tapping the cover still opens the viewer; Add/Change/Remove.
9. Place search: Goa, Karnataka, Kerala, Maharashtra, Tamil Nadu, Delhi, Bengaluru, Belagavi, Mumbai, Manali, London, Paris, Dubai, Tokyo, Switzerland first; offline still finds states and cities.
10. Empty-trip deletion: simple confirmation, Cancel first, trip gone from Home.
11. Typed-name deletion: Delete disabled until the exact name; one request on repeated taps; planning sentence shown when the trip has plan items.
12. Blocked deletion: shared trip (also after the other person left), unsettled, pending items, archived: plain reason, Archive offered where allowed, no Delete for ordinary members.
13. Storage cleanup retry: delete a trip with a cover in airplane mode, reconnect, open Home: file removed.
14. Rate limits: the "wait a minute" message on the 21st deletion / fast trip creation; nothing created.
15. Insights refresh after deletion: My spending, Whole trips, trends, categories and budgets no longer include the deleted trip; other trips unchanged.
16. Light and Dark: dialogs, red only on the final destructive button, readable contrast.

## Launch blockers that stay open (not part of this checkpoint)

1. Server-side image validation and metadata stripping (today the app re-encodes; a modified client could upload other bytes into its own folders).
2. Production security headers on the web host (HSTS, nosniff, referrer policy, permissions policy, frame-ancestors, CSP).
3. Edge rate limiting of the signed-out invitation preview (the database cannot key on an account).
4. CAPTCHA on sign-up, if automated sign-ups appear.
5. Remaining Expo dependency audit findings: 3 moderate, one chain (`minimatch` <- `@expo/fingerprint` <- `expo`), build tooling only; the only offered fix is a breaking downgrade to Expo 52, not taken. `npm audit fix --force` is not to be run.
6. Genuine concurrent PostgreSQL-session verification (step 7).
7. Physical-device verification (step 10), and live Supabase verification (steps 6, 8, 9).
8. A verified restore drill (step 4) and a backup routine for real users (free tier has no point-in-time recovery).
