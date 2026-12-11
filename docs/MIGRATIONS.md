# Database migrations

The schema is a forward-only series of numbered SQL files in `supabase/migrations/` (30 so far). They are the single source of truth; the database tests build a database from them and the apply packages below are generated from them.

| Files | Area |
|---|---|
| 20261118000000 – 20261118400000 | profiles, trips and members, edit and archive, member management, invitations |
| 20261123000000 – 20261123100000 | approval-based join requests, reusable invitation link (Supabase Vault) |
| 20261123200000 – 20261126000000 | expenses and their guards, split methods, repayments and reversals |
| 20261201000000 – 20261203100000 | guest proxy rules, expense date window, personal expenses and budgets, owner-recorded repayments, profile photos, legal acceptance, trip covers |
| 20261209100000 – 20261210235000 | destination place, onboarding state, itinerary, packing, tasks, polls, plan summary |
| 20261211100000 | private trip cover photos (bucket, policies, `set_trip_cover_photo`) |
| 20261211110000 | general invitation links always valid for 7 days |
| 20261211120000 | per-account rate limits and photo-upload quotas |
| 20261211130000 | permanent trip deletion (see [TRIP_DELETION.md](TRIP_DELETION.md)) |

## New project
Create a Supabase project, then in the SQL Editor run **every file in `supabase/migrations/` in filename order**, each wrapped in `begin; … commit;` (the files contain no transaction statements of their own). Do not use `supabase db push`, `db reset` or migration repair against a project that holds data you care about.

## Existing project that already has migrations 1–26 applied
Use the generated packages in `supabase/apply/`, one tab each, **in this order**, pressing Run once per file:

| Step | File | Effect |
|---|---|---|
| 1 | `M27_M30_1_PREFLIGHT_READONLY.sql` | read-only; every row `ok = true` and the last row `READY` |
| 2 | `M27_2_RUN_ONCE.sql` | #27 private trip covers |
| 3 | `M28_3_RUN_ONCE.sql` | #28 7-day invitation links |
| 4 | `M29_4_RUN_ONCE.sql` | #29 rate limits and upload quotas |
| 5 | `M30_5_RUN_ONCE.sql` | #30 trip deletion |
| 6 | `M27_M30_6_VERIFY_READONLY.sql` | read-only; every row `ok = true`, last row `ALL GOOD` |

Each RUN ONCE file is a single transaction with a guard: it refuses to run if an earlier step is missing or if it was already applied, and any error rolls the whole step back. They contain the migration source verbatim (a test compares them byte for byte) and are produced by `node supabase/apply/build-m27-m30.mjs`. Nothing in the package drops or truncates data. There is deliberately no undo script.

SHA-256 of the four migration files (LF line endings, as committed):

```
8211f2abf37a22f6737c746685bb46a4dea516c6450709c1f4a5e4096ac5d99f  20261211100000_trip_cover_photos.sql
6c290188f5eb57fbd0a4a0349912bc71b71cdd9b2ae243321d832c4b70165046  20261211110000_invite_fixed_expiry.sql
c0e3c9ae6acdff45488d34c8c0f3cb23f9a9d483cdc79d8dd5e1c13dd1b766f3  20261211120000_rate_limits_and_upload_quotas.sql
85e3954411f5dadebd621d7c2f1afc30e08c69bb20977c6a13e9024be168793d  20261211130000_trip_deletion.sql
```

## What the migrations change
* #27: a private `trip-covers` bucket (JPEG, 1 MB), member-read / admin-write policies, at most four files per trip folder, a path check constraint, `set_trip_cover_photo()`.
* #28: replaces `create_invite` (same signature); the general link is always 7 days.
* #29: a counter table with no grants, internal limit functions, `BEFORE INSERT` triggers on the tables where rows are created, and a restrictive Storage insert policy for uploads. Changes no existing function, policy or row. See [RATE_LIMITING_AND_ABUSE.md](RATE_LIMITING_AND_ABUSE.md).
* #30: the two deletion functions, a clean-up list for cover files with two exact-path Storage policies, and six repayment-history foreign keys changed to `DEFERRABLE INITIALLY IMMEDIATE` (ordinary writes are still checked per statement). It replaces `trip_cover_can_upload` and `upload_within_limits` (same signatures and rights). It needs #27 and #29 first.

The security review of #27–#30 is in [SECURITY_REVIEW.md](SECURITY_REVIEW.md).

## Tests
`npm test --workspace @tripmate/db` builds the database from the real migration files on PGlite and tests behaviour, permissions, the security audit (an explicit allow-list of every function callable by signed-in or signed-out users), the apply packages and a clean-install equivalence check.
