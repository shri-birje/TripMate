# Security review: migrations #27 (trip covers), #28 (7-day invitation links) and #29 (rate limits, upload quotas)

Reviewed 2026-12-10 (#27, #28) and 2026-12-11 (#29) against the migration files and their tests (`supabase/tests/trip-cover-photos.test.ts`, `trip-invites.test.ts`, `security-audit.test.ts`; 719 database tests passing locally). Local PostgreSQL-in-WebAssembly with Storage stand-ins: it proves the SQL, not Supabase's Storage service; the real-project checks are in the manual checklist.

## #27 Custom trip covers

| Requirement | Finding |
|---|---|
| Private storage | Bucket `public = false`; pictures are shown only through signed URLs. Verified by test and by step 4. |
| Active-member read | The select policy calls `trip_cover_can_read`, true only for an **active** member (`trip_role_of` filters `status = 'active'`). Former, removed and unrelated users get nothing. Archived trips remain readable. |
| Admin-only write | Insert needs `trip_cover_can_upload` (active admin, trip `active`, fewer than 4 files in the folder); delete needs `trip_cover_can_write` (active admin of an active trip). No update policy at all: names are unique, so files are never overwritten. `set_trip_cover_photo` re-checks admin and status. |
| Archived trips | Upload, replace and remove are refused in the policies and in the function. Viewing still works. Consequence: a failed cleanup on an archived trip cannot be deleted by the app (see orphans). |
| Cross-trip isolation | The file path must be `<trip id>/<uuid>.jpg`, the folder must be the caller's own trip, `trips.cover_image_path` has a check constraint that it equals `<this trip id>/<uuid>.jpg`, and the function verifies the object exists in that folder. A made-up or foreign path is refused. |
| Image validation | Server side: JPEG mime type only (the bucket's allow-list) and a 1 MB limit, plus the strict name pattern. **The server does not inspect the bytes**: Supabase Storage trusts the declared content type, and there is no free server-side image processor. The app validates the real file signature before editing and re-encodes every picture to a fresh JPEG. A malicious administrator using a modified client could therefore store arbitrary bytes (at most 1 MB, served as `image/jpeg`, visible only to that trip's members, never executed). Accepted residual risk. |
| Size / count | 1 MB per file, at most 4 files per trip folder (normally 1, briefly 2 while replacing), and (#29) at most 24 cover files across the trips an account administers and 20 uploads an hour, so an administrator cannot fill the free-tier storage. The app also sweeps leftover files in the folder after each successful change. |
| Metadata stripping | Done in the app: the crop is re-encoded through the image library, which drops EXIF/location. Not enforceable on the server for a modified client (same residual risk). |
| Failed upload / replacement | Order is upload, then `set_trip_cover_photo`, then delete the old file. A failed upload changes nothing; a failed save deletes the new file; the previous cover is kept until the new one is in place. |
| Concurrent administrators | `set_trip_cover_photo` locks the trip row (`for update`) and returns the previous path from inside the lock, so two administrators replacing at once each delete only the file they replaced, never the other's new one. |
| Signed URL expiry | **Reduced to 15 minutes** (cached 12) in this release. A removed member can no longer mint new links at once, but a link already issued stays usable until it expires (up to 15 minutes), and anyone given that link can open it for that time. Accepted. |
| Orphans | A crash between upload and save, or between save and deleting the old file, leaves at most a few small files. The runbook has a read-only listing query; deletion is manual. Files of a trip that is later hard-deleted are also not removed automatically. |
| Other storage policies | The migration refuses to run if another permissive policy could grant access to the bucket. |
| Grants | Helpers and the function are executable by `authenticated` only (not `anon`, not `public`); all are `security definer` with an empty search_path and use `auth.uid()` (checked by the repository's security audit test). |

No change was needed beyond the per-folder file limit added during this review (it was added before the migration was ever applied).

## #28 Fixed 7-day general invitation links

| Requirement | Finding |
|---|---|
| Server-enforced 7 days | `create_invite` ignores `p_expires_in_hours` for the general link and always sets `expires_at = now() + 168 hours`. The screen cannot change it. Tested with several caller values. |
| Backward compatibility | Same signature `(uuid, uuid, int)` and same grants, so older callers keep working; they just no longer control the general link's duration. Existing invitations are not modified (tested). |
| Expired and revoked links | Unchanged: the join path already rejects expired and revoked tokens. An expired link is cleared (and its encrypted secret removed) when a new link is created. |
| Pending join requests | Stored in a separate table and untouched by either migration; revoking or replacing a link never deletes requests (the revoke dialog says so, and tests cover it). |
| Claim links | A guest's claim link keeps its validated 1 to 720 hours (default 168), single use and show-once rules (tested). |
| Other rules | Admin only, one valid general link per trip, refusal while a valid one exists, token encrypted in the vault, administrator approval of every request: all unchanged. |

No defects found in #28.

## #29 Rate limits and upload quotas

| Requirement | Finding |
|---|---|
| Cannot be bypassed by a modified app | Limits are database triggers and a Storage policy, not client code. They sit on the tables where rows are created, so every code path that creates a row is counted. |
| Row-level security not weakened | Triggers add a check and change no policy. The new Storage policy is `RESTRICTIVE` (AND-ed with every existing policy: it can only narrow access, never grant it). No existing function, grant, policy or row is changed. |
| Counters are private | `rate_limit_counters`: row-level security on, **no grants** to `anon`, `authenticated` or `public` (tested: select, update and the internal functions all fail with "permission denied"). The three internal functions (`rate_limit_take`, `rate_limit_hit`, `rate_limit_trigger`) are `SECURITY DEFINER`, empty `search_path`, **not callable by the app**. The one app-callable helper (`upload_within_limits`) is used by the Storage policy, uses `auth.uid()` and is not callable by `anon`. |
| Account scoping | Everything is keyed on `auth.uid()`; one account's activity can never consume another's allowance (tested). Calls without an account (internal, signed-out) are not counted. |
| Concurrency | A counter upsert is atomic. Uploads take a per-account advisory lock before counting, so two simultaneous uploads cannot both pass the folder quota. |
| No penalty for errors, no duplicate mutations | Count and insert share a transaction: a request that fails or is refused rolls back its count and inserts nothing (tested: 40 invalid trip creations leave the counter at the three real ones). Expenses and repayments remain idempotent by id, so a retry inserts nothing and is not counted. |
| 429 and retry guidance | SQLSTATE `PT429`, message `rate_limited`, hint `retry_after=<seconds>` (PostgREST answers HTTP 429); the app shows a fixed friendly message. |
| Sensitive logging | None: the table holds account id, operation name, window start and a count; old rows (over two days) are deleted when the account starts a new window. |
| Limits of the design | Fixed windows allow up to twice the limit at a boundary. Signed-out `preview_invite` is not limited here (no account to key on); see `docs/RATE_LIMITING_AND_ABUSE.md`. The Supabase Storage service's own behaviour on a policy refusal (a 403 "row-level security" error) is verified only by the manual live checklist. |
| Test coverage | `supabase/tests/rate-limits.test.ts` (9 tests) runs with the triggers on; every other suite runs with the `rl_*` triggers dropped by the harness because they create more rows as one account than any person could in an hour (documented in `harness.ts`). The apply package test compares triggers and policies with a clean install that has them. |

## #30 Permanent trip deletion

| Requirement | Finding |
|---|---|
| Authorization | `delete_trip` and `get_trip_deletion_eligibility`: `SECURITY DEFINER`, empty `search_path`, `auth.uid()`, executable by `authenticated` only (not `anon`/`public`; tested and in verify step 6). The caller must be `trips.created_by` **and** an active administrator **and** the only registered person the trip has ever had. A stranger, former or removed member gets `trip_not_found`; a member or a second administrator gets `not_owner`. |
| No direct deletion | Nobody but the table owner has DELETE on `trips` (tested: `permission denied`); no policy added. The rules helper `trip_deletion_state` and the clean-up table are not reachable by the app. |
| Server-side rules | Every rule is evaluated in the database, after taking the trip row `FOR UPDATE` (the lock every writer takes first), and again inside the deleting transaction; nothing the client says about eligibility is used. The typed name is enforced server-side for trips with data. |
| Historical collaboration | The permanent `trip_collaboration` marker **or** any other account in `trip_members` (any status) blocks deletion; tested after the other person left and for a second administrator. |
| Financial invariants | Deletion requires zero balances and nothing pending; no repayment/expense row is changed, only removed with the whole trip. Audit tables are unchanged and still refuse direct update, delete and truncate (tested after #30). The six relaxed foreign keys are still checked immediately in ordinary use (tested) and are re-checked before `delete_trip` returns. |
| Transactionality | One transaction; a failure after the delete rolls back rows, Vault secrets, clean-up records and the rate-limit count (tested with an injected failure). |
| Storage | No Storage policy weakened: two additive policies (select + delete) cover only object names listed for the caller in `trip_cover_cleanups`, which `delete_trip` fills with that trip's own cover objects. Tested: another person, another trip's cover, an avatar and a wrong-bucket path are not removable; completing a record requires the file to be gone; repeats are harmless. |
| Residual | Simultaneous-session behaviour is proved only by lock-order inspection and second-caller-after-first simulations (single-connection test engine); the two-session checks are on the live checklist. A person who never opens the app again after deleting a trip leaves its cover file in Storage until a manual sweep (private, at most 4 files, counted by nothing). Backups on the free tier are not point-in-time: a deletion cannot be undone, which is why the rules and the typed name are strict. |
