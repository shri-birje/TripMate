# M9 repair after the accidental undo

Use only if the live project shows the planning tables, `trips.destination_*`, `create_trip`/`update_trip`, `complete_onboarding` as missing (read-only preflight below proves it).
Everything is run in the **Supabase SQL Editor of the ORIGINAL project** (not the recovery project). No CLI, no `db push`, nothing to save.

Files (all outside `supabase/migrations`, so no clean install can run them):

| File | Kind |
|---|---|
| `supabase/repair/M9_REPAIR_PREFLIGHT.sql` | READ-ONLY |
| `supabase/repair/M9_REPAIR_AFTER_UNDO.sql` | RUN ONCE: one transaction (generated from the real migrations; do not edit) |
| `supabase/repair/M9_REPAIR_VERIFY.sql` | READ-ONLY |

## Steps

1. **RUN (read-only):** open a new SQL Editor tab, paste all of `M9_REPAIR_PREFLIGHT.sql`, press Run.
   Expected: 6 rows with `ok = true` and a last row **READY: safe to run the repair**. If it says NOT READY, stop and send me the output.
2. **RUN ONCE:** new tab, paste all of `M9_REPAIR_AFTER_UNDO.sql` (about 1,460 lines), press Run **once**.
   Expected: success with no error. It is a single transaction: any error (including the script's own `REPAIR ABORTED` guards) rolls back everything and changes nothing.
   Do not press Run again after a success: the guard will refuse (that is correct).
   One transaction is enough, so there is no reason to split it.
3. **RUN (read-only):** new tab, paste all of `M9_REPAIR_VERIFY.sql`, Run.
   Expected: every `ok = true` and **ALL GOOD**; the last `info:` row shows your trip/expense/repayment/profile counts (they must equal what you had before).
4. Hard-reload the web app (Ctrl+Shift+R). Trip details, Insights, Create trip and Edit trip should work.

Never run the undo section of `M9_MIGRATION_RUNBOOK.md` again. Its step 2 (restoring #19's functions) is mandatory in the same transaction as step 1.

## What was and was not lost (honest)

- **Lost when the undo committed, and NOT recovered by the repair** (the tables/columns are recreated empty): every itinerary activity, packing item (personal and shared), task, poll, option and vote; every `destination_address`/`destination_lat`/`destination_lng` saved since #20 (the trip's text destination is untouched; re-pick the place by editing the trip); the individual `onboarding_completed_at` times.
- **Onboarding:** migration #21 re-stamps every existing profile as onboarded when it runs, so nobody sees the introduction again, but the original completion times are not restored.
- **Side effect:** that same stamping touches `profiles.updated_at` once for every profile.
- **Not touched:** trips, trip members, expenses, payers, splits, repayments, reversals, budgets, categories, profile names/photos (proved by the local reproduction: every surviving row identical, apart from that timestamp).
- Anything you added after the undo and before the repair is kept; if you re-created data in the meantime that conflicts, the preflight will say NOT READY.

## How it was tested

`supabase/tests/m9-repair.test.ts` applies #1-#26 with seeded trip/expense/repayment/profile data, runs the runbook's own undo text through step 1, checks the state equals your three live results, runs preflight, repair and verification, then compares columns, constraints, indexes, triggers, RLS policies, grants and function bodies (security properties included) against a clean #1-#26 install, and compares all surviving rows. It also proves the script refuses to run twice, on a healthy database, or without the financial tables, and rolls back completely on a late failure. This is a local PGlite test, not real Supabase.
