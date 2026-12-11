# Architecture

TripMate is one TypeScript monorepo. The same Expo / React Native Web app runs on Android, iOS and the web and talks **directly to Supabase**; the rules that protect money and membership live in the database, not in the client.

```
apps/app        Expo Router app (Android, iOS, web)
apps/api        Hono service (health endpoint only today; the app does not use it for product writes)
packages/core   Pure TypeScript: money, splits, balances, repayments, budgets, insights, planning rules, currency
supabase/       Numbered SQL migrations, apply packages, and the database test suite (PGlite)
scripts/        Browser regression suite (Playwright), data builders, Supabase reachability check
```

## Data flow

* **Reads** go straight to PostgREST under **row-level security**: a person sees only trips they are an active member of. Strangers, former and removed members get the same "not found" as for a trip that does not exist.
* **Writes** never touch tables. Signed-in users have no INSERT/UPDATE/DELETE rights on trip data; every change is a `SECURITY DEFINER` function with a pinned empty `search_path` that identifies the caller with `auth.uid()`, takes the **trip row lock first** (`SELECT … FOR UPDATE`), validates, writes and records history in one transaction. Because every writer takes the same lock first, joins, invitations, guest claims, expenses, repayments, budgets, plan edits, cover uploads and trip deletion serialise per trip.
* **Optimistic concurrency:** edits carry the version the user saw; a stale edit is refused instead of overwriting.
* **Staying current:** the focused screen re-reads its own data about every 30 seconds (single-flight, silent, backs off after failures) and on foreground/reconnect; pull-to-refresh on the phone. Realtime was evaluated and not needed.

## Money and balances

* Amounts are **integer minor units** (paise); never floating point. The same arithmetic exists in `packages/core` and in SQL and is tested against shared vectors.
* Splits: equal, exact, percentage and shares; the remainder of an equal split goes deterministically to the lowest member ids, so shares always sum to the amount (verified by a deferred database trigger).
* Balance = paid − share ± **confirmed, unreversed** repayments. Pending, rejected and cancelled repayments never count. Private (personal) expenses are never part of shared balances.
* Expense history and repayment events are **append-only** (triggers refuse update, delete and truncate for every role, including the owner; only a whole-trip cascade is exempt).
* Repayments follow a state machine (pending → confirmed / rejected / cancelled) with reversal requests, acknowledgement and a two-administrator override for corrections. A trip managed by one organiser can record repayments on behalf of guests, labelled as organiser-recorded.
* Expenses and repayments are **idempotent by a client-generated id**: a retried request cannot be recorded twice.

Details: [BUSINESS_LOGIC.md](BUSINESS_LOGIC.md), [PLANNING.md](PLANNING.md).

## Membership and trips

Roles are administrator and member; guests are named placeholders a real person can later claim. Invitations are 256-bit tokens stored hashed (the shareable link is kept in Supabase Vault), valid 7 days, and **never add anyone by themselves**: an administrator approves each join request. A permanent collaboration marker records that a trip has ever had two registered people. Archiving keeps everything read-only; Leave Trip is refused while a balance or a pending repayment involves the person. Permanent deletion is owner-only and heavily restricted: [TRIP_DELETION.md](TRIP_DELETION.md).

## Storage, abuse limits, privacy

* Profile photos and trip covers live in **private** buckets (JPEG, size limits, per-folder and per-account quotas) and are shown through 15-minute signed links. Images are re-encoded on the device; see [PHOTO_STORAGE_SECURITY.md](PHOTO_STORAGE_SECURITY.md) for what is and is not a server guarantee.
* Per-account rate limits (HTTP 429) on creating trips, invitations, join requests, expenses, repayments, polls and plan items, and on uploads: [RATE_LIMITING_AND_ABUSE.md](RATE_LIMITING_AND_ABUSE.md).
* Only the Supabase publishable key is used in the client; the app refuses to start with a secret key. Destination search is answered from a bundled GeoNames dataset first and falls back to the Open-Meteo geocoder; only the typed text is sent ([PLACES_DATA.md](PLACES_DATA.md)).

## Testing

`packages/core` and `apps/app` use Vitest; `supabase/` runs the **real migrations on PGlite** (a real PostgreSQL engine in-process) with permission, concurrency-ordering, financial-invariant and security-audit tests; `scripts/ui-check.ts` drives the real app in Chromium against a simulated Supabase. Real concurrent sessions and physical-device behaviour are verified manually (see [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md)).
