# Rate limiting and abuse prevention

## Architecture first (what protects what)

TripMate has **two** back-end paths, and they are protected differently:

| Path | Used for | Hono API middleware protects it? |
|---|---|---|
| **Direct to Supabase** (PostgREST functions / tables, Auth, Storage) | Everything the app does today: trips, members, invitations, expenses, repayments, plan, photos, sign-in | **No.** The Hono API (`apps/api`) is not in this path, so nothing there can limit these calls. |
| Hono API (`apps/api`) | Health/readiness and future server-side jobs | Yes, but it carries none of the product's writes. |

So limits for the product have to live **in Supabase** (Auth settings, database, Storage), not in Hono. Do not assume Hono middleware covers RPCs.

## Existing, new, deferred

| Area | Status | Where | Limit / behaviour |
|---|---|---|---|
| Sign-in, sign-up, password recovery, email sending, OTP | **Existing** (Supabase Auth, server side) | Dashboard > Authentication > Rate Limits | Defaults; built-in email is ~2/hour: configure custom SMTP and review the numbers before launch (checklist in `PRODUCTION_AUDIT.md`). The app also waits 60 s before "Send again" and shows enumeration-safe messages. |
| Creating trips | **New (#29)** | trigger on `trips` | 15 per hour, 60 per day, per account |
| Adding people (guests, approvals) | **New (#29)** | trigger on `trip_members` | 120 per hour |
| Creating invitation links | **New (#29)** | trigger on `trip_invites` | 30 per hour |
| Join requests | **New (#29)** | trigger on `trip_join_requests` | 20 per hour, 60 per day (plus the existing 50 waiting requests per trip and one per account per link) |
| Expenses (shared and personal) | **New (#29)** | trigger on `expenses` | 200 per hour, 1 000 per day (plus the existing 2 000 per trip) |
| Repayments | **New (#29)** | trigger on `repayments` | 60 per hour, 300 per day |
| Polls and votes | **New (#29)** | `trip_polls`, `trip_poll_votes` | 30 polls, 400 votes per hour |
| Plan items (activities, tasks, packing) | **New (#29)** | four tables, one shared counter | 400 per hour (plus the existing per-trip list limits) |
| Photo uploads (avatars, covers) | **New (#29)** | restrictive Storage insert policy | 20 uploads per hour per account and bucket; 8 files per avatar folder; 24 cover files across a person's administered trips; 4 per trip (#27) |
| Destination search | **Existing + improved** (client) | `placesApi.ts` | no request before 3 letters, 350 ms debounce, abort stale requests, 50-query cache, offline answers first, live half pauses 60 s after a 429/5xx/timeout |
| Expensive reads | **Existing** | PostgREST | Supabase's 8 s statement timeout for `authenticated`, 1 000-row response cap; the app pages ledgers; Home/Insights fan-out reduced this release (see `PERFORMANCE_REPORT.md`) |
| `preview_invite` (signed out) | **Deferred (launch task)** | none | No account to count, so the database cannot key a limit on it. Tokens are 256 bits, hashed, and every unusable token gives the identical empty answer, so guessing is infeasible; the residual risk is load, not disclosure. Put an edge/WAF rate limit in front of the API host at launch (Cloudflare free plan). |
| Per-IP limits, CAPTCHA on sign-up, account lockout | **Deferred** | none | Supabase Auth offers CAPTCHA (Turnstile/hCaptcha) in the dashboard; enable it before public launch if sign-up abuse appears. |
| Profile updates, legal acceptance, onboarding state | **Deferred (low risk)** | none | Updates, not creations; bounded by row-level security and constraints. |

## How the new limits work (migration #29)

* One counter row per (account, operation, fixed time window) in `public.rate_limit_counters` (no grants, row-level security on, no policy: unreachable from the API).
* `BEFORE INSERT` triggers on the tables where rows are created, so **every** path that creates a row is counted, with no change to any existing function and no
  change to any policy. A limit raises SQLSTATE **PT429** with message `rate_limited` and hint `retry_after=<seconds>`; PostgREST answers **HTTP 429**.
* The app shows "You're doing that a lot. Please wait a minute and try again." (`lib/rateLimit.ts`, wired into the trip, expense, repayment, invitation, member and plan error mappers).
* **No duplicate financial mutation on retry.** The count and the insert are in one transaction: a refused request inserts nothing, and a request that fails validation rolls its
  count back, so a person is never penalised for an error. Expenses and repayments are also idempotent by their client-generated id: a retry of one that already succeeded
  inserts no row (so it is not counted and cannot be recorded twice).
* Fixed windows allow up to twice the limit around a window boundary; accepted for simplicity and zero extra infrastructure (no Redis, no paid service).
* Row-level security is **not** weakened: the triggers only add a check; the Storage policy is `RESTRICTIVE` (AND-ed with every existing policy, it can only narrow access).
* Nothing sensitive is logged: the counter holds an account id, an operation name, a window start and a number.
* Client side: submit buttons are disabled while a request is in flight (`busy` refs in every form), search is debounced, pull-to-refresh is single-flight.

## Residual risk / launch tasks

1. Edge limit for `preview_invite` and the API host (deferred above).
2. Review Supabase Auth rate limits and enable custom SMTP (already required by the setup guide).
3. Consider CAPTCHA on sign-up if automated registrations appear.
4. The limits are sized for real people; if a legitimate group importing a long trip hits the daily expense limit, raise it with a new forward-only migration (`create or replace` is not needed: drop and recreate the trigger with new arguments).
