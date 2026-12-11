# Migrations #27 to #30: private trip covers, 7-day invitation links, rate limits and upload quotas, permanent trip deletion

**Not applied yet. Apply only after approval.** Use the Supabase SQL Editor of the ORIGINAL project only. Do not use `db push`, `db reset` or migration repair. Do not touch the recovery project. Do not re-run migrations #1 to #26. Apply all four together, in the order below, once, after the final review.

| # | Migration file (source of truth) | Purpose |
|---|---|---|
| 27 | `supabase/migrations/20261211100000_trip_cover_photos.sql` | Private `trip-covers` bucket, storage policies, `set_trip_cover_photo()` |
| 28 | `supabase/migrations/20261211110000_invite_fixed_expiry.sql` | The general invitation link is always valid for 7 days (enforced in `create_invite`) |
| 29 | `supabase/migrations/20261211120000_rate_limits_and_upload_quotas.sql` | Per-account rate limits (HTTP 429) on creating trips, invitations, join requests, expenses, repayments, polls and plan items; photo-upload quotas for avatars and covers (`docs/RATE_LIMITING_AND_ABUSE.md`) |
| 30 | `supabase/migrations/20261211130000_trip_deletion.sql` | Permanent deletion of a trip by its owner: `get_trip_deletion_eligibility`, `delete_trip`, post-commit cover clean-up list, six repayment-history foreign keys made `DEFERRABLE INITIALLY IMMEDIATE` (`docs/TRIP_DELETION_DESIGN.md`). **Needs #27 and #29 first.** |

The six files you paste are in `supabase/apply/` (outside the migrations folder, so no clean install or tool can run them by accident). The four RUN ONCE files are generated from the real migration files by `node apply/build-m27-m30.mjs` and contain them verbatim.

## The six steps, in this order

| Step | Label | File to paste | Expected result |
|---|---|---|---|
| 1 | **RUN** (read-only preflight) | `supabase/apply/M27_M30_1_PREFLIGHT_READONLY.sql` | Every row `ok = true`, last row **READY: safe to continue with step 2 (migration #27)**. If it says NOT READY, stop and send me the output. |
| 2 | **RUN ONCE** (migration #27) | `supabase/apply/M27_2_RUN_ONCE.sql` | Success, no error. |
| 3 | **RUN ONCE** (migration #28) | `supabase/apply/M28_3_RUN_ONCE.sql` | Success, no error. |
| 4 | **RUN ONCE** (migration #29) | `supabase/apply/M29_4_RUN_ONCE.sql` | Success, no error. |
| 5 | **RUN ONCE** (migration #30) | `supabase/apply/M30_5_RUN_ONCE.sql` | Success, no error. |
| 6 | **RUN** (read-only verification) | `supabase/apply/M27_M30_6_VERIFY_READONLY.sql` | Every row `ok = true`, last result row **ALL GOOD**, and an `info:` row whose counts equal what you had before. |

How to run each: open a **new** SQL Editor tab, paste the **whole** file, press Run **once**. Then hard-reload the web app after step 6.

Safety built into the files:

- Steps 2, 3, 4 and 5 are each **one transaction with a guard at the start**. Any error, including the guard's own `ABORTED` messages, rolls back that step completely and changes nothing.
- Step 3 refuses to run unless step 2 has been applied, step 4 refuses unless steps 2 and 3 have, and step 5 refuses unless steps 2 to 4 have (`ABORTED: #27 / #28 / #29 has not been applied yet`).
- Pressing Run a second time on step 2, 3, 4 or 5 after a success is refused (`ABORTED ... already applied`). That refusal is correct and harmless; do not look for a way around it.
- Steps 1 and 6 only read. Nothing in this package drops, deletes or truncates anything, and none of it modifies a trip, expense, repayment, budget, profile, member or existing invitation.

If any step shows an error or a result other than expected: **stop, do not run anything else, and send me the exact output.**

## What it changes, and what it does not

- #29 adds one table (`rate_limit_counters`, no grants), four internal functions the app cannot call, one app-callable helper used only by a Storage policy, 16 `rl_*` triggers on the tables where rows are created, and one RESTRICTIVE Storage insert policy. It changes no existing function, policy, grant or row.
- #30 adds one table (`trip_cover_cleanups`, no grants), two app-callable functions (`get_trip_deletion_eligibility`, `delete_trip`), three small clean-up helpers, one internal rules function the app cannot call, two Storage policies limited to the exact paths listed for the person who deleted a trip, and **changes six existing foreign keys** (`repayment_events_actor_fk`, `repayment_events_represented_fk`, `repayment_reversals_requested_by_fk`, `_requested_for_fk`, `_proposer_fk`, `_decider_fk`) from not-deferrable to `DEFERRABLE INITIALLY IMMEDIATE`: ordinary writes are checked exactly as before. It also replaces `trip_cover_can_upload` (same signature) with a version that share-locks the trip row. It modifies no row.
- #27 adds one private storage bucket, three storage policies, four small helper functions, one table check constraint and `set_trip_cover_photo()`, and replaces `create_invite` (same signature) with a version that fixes the general link at 7 days.
- Does **not** modify any row. A general link created earlier keeps its own expiry until it expires or is revoked. A guest's claim link keeps its own rules (single use, validated duration, default 7 days).
- `trips.cover_image_path` has existed since migration 1 and was never used; the preflight confirms it is empty everywhere.
- Security review and residual limits: `docs/M27_M30_SECURITY_REVIEW.md`. After applying #29 a fixed-window limit starts counting from the first creation; nothing needs to be configured.

## Cleaning up abandoned cover files (read-only listing)

A failed upload (or a browser closed mid-upload) can leave one small unreferenced file. This lists them; deleting is done by hand in the dashboard (Storage, trip-covers) and is never automatic:

```sql
select o.name, o.created_at
  from storage.objects o
 where o.bucket_id = 'trip-covers'
   and not exists (select 1 from public.trips t where t.cover_image_path = o.name)
 order by o.created_at;
```

## Reference only (do not run as part of the rollout)

There is deliberately no undo script in this package. Both changes are additive and harmless if left in place. If you ever need to remove them, ask first; never run any undo from memory (the earlier accidental undo is why).
