# M7 close-out: evidence, the guest-correction finding, and the remaining steps (one consolidated pass)

M7 is **functionally complete and NOT yet closed.** It closes when every row marked OPEN below has a recorded result. Nothing here is marked passed unless it was actually performed.

## 1. Evidence

| Item | Layer | Status |
|---|---|---|
| Lifecycle, corrections, guest proxies, membership, archive (stages 1 to 6) | Live Supabase, performed by the owner | **PASS (user-reported)** |
| Database suite for the ten functions (73 tests at the last full run) + 4 new tests for migration #13 | Local, real Postgres engine | **77/77 pass** (repayments file). Security-audit and fixture tests: 25/25 |
| Core unit tests | Local | 801 pass |
| App unit tests | Local | 470 pass |
| Fake-backend browser scenarios U, V, P, S, Q, R | Browser simulation (NOT live, NOT native) | 203, 8, 48, 92, 55, 121 pass (before the landing-page wording change; Q re-run below) |
| Previous complete browser regression | Browser simulation | 1,376/1,376 (before the Repayments refinement) |
| Guest-correction authorisation defect: migration #13 written and tested | Local | **DONE locally. Applying it live is OPEN** |
| Live pagination | Live Supabase, owner runs the script | **OPEN** |
| Five two-session races | Live Supabase, owner runs the script, opt-in writes | **OPEN** |
| Native layout, keyboard and bottom-bar checks | Real Android and iOS devices | **OPEN** (a real Android phone found the overflows; the corrected layouts have not yet been re-checked on it) |
| Landing-page repayment wording | Website | **DONE** (describes recording and confirmation; says TripMate never moves money) |
| Consistent-snapshot evaluation | n/a | Deferred to production readiness (mandatory before public access) |

## 2. The guest-correction permission mismatch: resolved as a real database defect

**Question.** The app hid "request a correction for a guest" from the admin who confirmed the payment; the database did not.

**Review.** ADR-066 R4a: an admin may represent a guest party, but "is not a party, not the recorder, and **is not acting for the other side**". R4b: "**No admin ever acts on both sides of the same repayment.**" In the events history the admin who confirms for a guest receiver acts for the **receiver** side (actor = admin, represented = the guest receiver).

| Case | Side confirmed for | Side the correction is for | Approved rule | Database before #13 | UI before |
|---|---|---|---|---|---|
| Admin confirmed for guest receiver, now requests for the **same** guest | receiver | receiver | allowed (same side) | allowed | **hidden (too strict)** |
| Admin confirmed for guest receiver, now requests for the **guest payer** | receiver | payer | **forbidden** | **allowed (defect)** | hidden |
| Admin confirmed for guest receiver, now **answers for the guest payer** a correction asked on the receiver's side (R4b) | receiver | payer | **forbidden** | **allowed (defect)** | offered (defect in preview) |

So both layers were wrong in different ways. No balance could move on its own (a correction still needs the other side's agreement), but the approved rule was not enforced.

**Fix (forward-only; migration #12 untouched).**
- `supabase/migrations/20261201000000_guest_proxy_side_conflict.sql` (migration **#13**, written and tested locally, **not applied live**): a locked-down helper `repayment_proxy_side_conflict`, and the same reversal guard trigger with two added checks (request and answer). Acting again for the **same** guest stays allowed.
- Tests: 4 new database tests; a mutation check confirmed that 2 of them fail without the migration. 801 core tests include the updated preview rules.
- UI preview (`proxySideConflict` in core) now follows the database exactly: it offers the same-side action the old preview hid and stops offering the opposite-side actions.

**To close this item:** apply migration #13 to the live project (you, after review), then run the quick live check in section 4.

## 3. The remaining checklist, in order (one PowerShell window, one sitting)

Passwords are typed at hidden prompts and never sent to me. Tick each step only when you have actually done it.

**Step 1. Apply migration #13 (review result: ready).** Review: the only change to the guard function is **5 added lines, 0 removed**; the new helper has no grants; there is no table, column, policy, data or destructive statement; it is safe to re-run. In the Supabase SQL editor, paste the contents of `supabase/migrations/20261201000000_guest_proxy_side_conflict.sql` and run it. Then verify:
```sql
select proname from pg_proc where proname = 'repayment_proxy_side_conflict';
select has_function_privilege('anon', 'public.repayment_proxy_side_conflict(uuid,uuid,uuid)', 'execute') as anon_can_run,
       has_function_privilege('authenticated', 'public.repayment_proxy_side_conflict(uuid,uuid,uuid)', 'execute') as signed_in_can_run;
```
Expected: one row for the first query, and **false, false** for the second. (Behaviour is covered by the local database tests; a live functional check is optional.)

**Step 2. Load settings and credentials once.** In a new window: `cd E:TripMate`, then steps 3 and 4 of `docs/M7_LIVE_RUN_INSTRUCTIONS.md` (project URL and publishable key from `appsapp.env`; the trip id and the Test A, B and C emails and hidden passwords).

**Step 3. Pagination (read-only).** On a trip named `ZZ Test M7 - paging` (Test A creator and admin; Test B and C members), create in the app: 3 small expenses shared by A, B and C; 3 repayments from Test B to Test A that Test A confirms; and 3 correction requests (one per confirmed payment, from Test B), each withdrawn before the next. Then:
```powershell
$env:M7_TEST_TRIP_ID = '<that trip id>'
$env:M7_PAGE = '2'
npx tsx scripts/live-m7-verify.ts pagination
```
Expected: every table PASS and "genuinely multi-page". A table with too few rows prints NOT VERIFIED and counts as a failure: add rows to that table and rerun.

**Step 4. The five races (these write to the test trip).** Each race needs its own new, empty trip named `ZZ Test M7 - race N`, created by Test A, with Test B and C as members:
```powershell
$env:M7_TEST_TRIP_ID = '<trip id for race N>'
$env:M7_LIVE_WRITES = 'yes'
$env:M7_CONFIRM_TRIP_ID = $env:M7_TEST_TRIP_ID
npx tsx scripts/live-m7-verify.ts race 1     # then 2, 3, 4, 5, each with a new empty trip
```
Race 4 is the capacity-changing edit (the expense is edited to exclude Test B while Test A confirms B's pending payment); either order is accepted.

**Step 5. Clear everything:** section 7 of `docs/M7_LIVE_RUN_INSTRUCTIONS.md`.

**Step 6. Real Android phone** (`docs/M7_NATIVE_DEVICE_CHECKLIST.md`, Android column): the Repayments tab with long names and large amounts, all four tabs at your usual and a large font size, the filter pill, a payment with an active correction, the sole-admin explanation, and the Search keyboard behaviour.

**Step 7. iOS.** Record exactly one of: **completed** (iOS column filled in), **pending** (you will test later), or **unavailable** (no iOS device). An unavailable or pending iOS result is written as NOT RUN and never as passed; whether M7 may close with iOS unavailable is your decision.

**Step 8. Send me the PASS/FAIL lines only** (no passwords, keys or tokens). I then record them, run the final regression, do the security review and make the logical commits.

## 4. What I do after your results (no further input needed from you)
Record the results in `DEVELOPMENT_PROGRESS.md`; run the relevant final regression (database suite because a migration changed, core, app, type-checks, and the affected browser scenarios; the complete browser suite once if you want a full re-baseline); dependency and secret checks; logical local commits (never including the TypeScript, worker-limit, screenshot or design-preview files); push only when you say so.

## 5. Closing M7
M7 is marked Complete only when: migration #13 is applied and verified; pagination passes with every table multi-page; races 1 to 5 pass; the Android pass is recorded; the iOS status is recorded accurately; documentation is final; the regression and security review are clean. Until then M7 stays open and M8 is not started.

## Live results recorded so far
Pagination 25/25 PASS. Race 1 5/5 PASS. **Race 2: FAILED, cause was a wrong test expectation (see `DEVELOPMENT_PROGRESS.md`); the corrected script must be repeated live on a fresh empty trip before Race 2 counts as passed.** Races 3 to 5: NOT RUN.

## Final status (after the live pass and the last UI refinements)
| Item | Status |
|---|---|
| Live pagination | **PASS 25/25** (user-run) |
| Live races 1 to 5 | **PASS** (user-reported; Race 4 observed confirmation-first only; Race 5 acknowledged only; Race 2 passed after corrected assertions) |
| Android real device | repayments work and overflows fixed (user-reported); **one visual re-check of the new single-line navigation and filters is still needed** |
| iOS | **NOT RUN (unavailable or deferred)**; mandatory before an iOS release |
| Migration #13 live application and permission query | **NOT YET CONFIRMED.** Send me the result of the two SQL queries in step 1 (expected: one row; then false, false) |
| Final regression | done, see DEVELOPMENT_PROGRESS.md |
| Git | logical commits prepared; push awaits your approval |

**M7 CLOSED 2026-12-02.** Migration #13 applied live (permission check false, false); Android re-check passed (all seven items); iOS NOT RUN, deferred until release readiness (mandatory before any iOS release); final regression clean; commits pushed to origin/main.

