# Production performance and security audit (2026-12-11)

Scope: the repository and the local database tests. **I did not and cannot inspect the live Supabase dashboard**; section C is a checklist for you to tick there.

## A. What was checked in the repository

| Area | Result |
|---|---|
| Row-level security / grants | `supabase/tests/security-audit.test.ts` (719 database tests in total pass): every public table has RLS on; `anon` has no table rights except reading the current legal documents; every `SECURITY DEFINER` function sets an empty `search_path`, uses `auth.uid()` where callable by users, and is on an explicit allow-list; the signed-out `preview_invite` is the only function `anon` may run. #29 adds the rate-limit table (no grants) and functions (not app-callable). |
| Tenant isolation | Tested per feature: strangers, former and removed members get the same "not found" as a missing trip; covers and avatars are private with member-scoped read policies. |
| Auth / session | Publishable key only (a secret/service-role key in the app's environment is refused at start-up); PKCE sign-in; session in secure storage; sign-out clears every cache (query cache and signed-link cache); enumeration-safe sign-up and recovery messages. |
| Financial validation | Amounts are integers in minor units, sums verified by deferred triggers, expenses/repayments idempotent by id, append-only history; unchanged this release. |
| Indexes / N+1 | Per-trip foreign keys and the common filters are indexed (expenses by trip/date/category/creator, repayments by trip/status/party, members by trip/status/user, invites, join requests, plan tables). The remaining N+1 pattern is Home/Insights reading per trip on load (see `PERFORMANCE_REPORT.md`). |
| Pagination | Ledgers are read in pages (Supabase's 1 000-row cap); lists are bounded by per-trip limits (2 000 expenses, 50 members, plan list limits). |
| Images | Photos are re-encoded to 256 px / 1280x720 JPEGs, private, shown through 15-minute links cached in memory; no thumbnails service (free tier): the avatar is already a small file. |
| Timeouts / retry | New: every Supabase request ends in 30 s (120 s for Storage); destination search 8 s; photo steps 30-60 s; react-query retries are limited and failure back-off exists for live reads. |
| Environment variables / secrets | `apps/app/.env` is git-ignored and was never read; only `EXPO_PUBLIC_*` publishable values reach the app; the API reads its service key from its own environment and never logs it. No secret found in tracked files. |
| Logging | The API logger does **not** redact automatically: it relies on the written rule (`apps/api/src/logger.ts`) never to pass tokens, passwords, UPI ids or request bodies to it, and none do. The app writes nothing to the console in production code. Rate-limit and storage code store no personal data. |
| Dependencies | `npm audit --omit=dev` after the 2026-12-11 fix: **3 moderate findings, all one chain** (`minimatch` <- `@expo/fingerprint` <- `expo`, build tooling that is not shipped in the app; the only fix npm offers is a breaking downgrade to Expo 52, **not taken**). Fixed this release with a minimal, lock-file-only update (`npm update node-forge terser --package-lock-only`, six lines): `node-forge` 1.4.3 -> 1.4.4 (low; RSA multi-prime key parsing, GHSA-w73w-hhm4-q25p; used only by Expo's dev-server certificate tooling, never by the app) and `terser` 5.51.2 -> 5.51.4 (moderate; input source-map `sourcesContent` leak, GHSA-6jpm-p5cq-9q44; the Metro minifier: it could expose original source only if source maps are published, so **do not publish source maps** with the web build). Both are inside the ranges their parents already require (`^1.4.0`, `^5.15.0`), so no `package.json` changed and no major upgrade was made. `npm audit fix --force` was not run. |
| Security headers | There is no hosting configuration in the repository yet, so none are set. Before launch the host must send `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation off), `frame-ancestors 'none'` (or `X-Frame-Options: DENY`) and a Content-Security-Policy allowing only the app's own origin, the Supabase project URL, `geocoding-api.open-meteo.com` and Google sign-in. Not yet done: a launch task. |
| Free-tier usage | No Redis, no paid service, no Edge Functions, no Realtime. Destination search is mostly offline. Request volume per idle phone fell sharply (ADR-093). |
| Early-access controls | Accounts are open sign-up with email confirmation; there is no invite-only gate. If you want early access only, restrict sign-ups in the dashboard (Authentication > Sign In / Providers > disable new sign-ups, or add an allow-list), or enable CAPTCHA. |

## B. Defects found and fixed during the audit

* Performance regression (ADR-093).
* No upload quotas for avatars (a signed-in user could upload without limit into their own folder) and no per-account rate limits: fixed by migration #29 (not applied).
* Signed picture links lasted one hour: now 15 minutes.
* Hung requests had no timeout: fixed.
* Avatar signed links were requested once per avatar mount: now cached and shared.

## C. Manual checklist (Supabase dashboard; tick what you confirm, I have not seen your project)

**Security Advisor** (Database > Advisors > Security): run it after migrations #27-#29 and expect no errors. Review warnings for: *RLS disabled in public* (should be none), *Function search path mutable* (none expected: all set), *SECURITY DEFINER view* (none), *Extension in public*, *Leaked password protection disabled* (enable under Authentication > Sign In / Providers > Email "Prevent use of leaked passwords", available on paid plans only: note it if unavailable), *Auth OTP long expiry*, *Auth: insufficient MFA options*.

**Performance Advisor** (Database > Advisors > Performance): expect no *unindexed foreign keys* on tables the app reads; *Auth RLS initialization plan* warnings should be absent because policies use `(select auth.uid())`; *Unused index* notices on a fresh project are normal.

**Dashboard settings**
- [ ] Authentication > URL Configuration: only the exact redirect URLs in `docs/GOOGLE_AUTH_SETUP.md` / `SUPABASE_SETUP.md` (no wildcards); Site URL is the real site.
- [ ] Authentication > Sign In / Providers: "Confirm email" ON; Google configured; sign-ups open or restricted as you intend.
- [ ] Authentication > Rate Limits: review email, sign-in, sign-up and token refresh limits; configure **custom SMTP** (built-in email is about 2 per hour).
- [ ] Authentication > Attack Protection: enable CAPTCHA (Turnstile/hCaptcha) if you see automated sign-ups.
- [ ] Authentication > Sessions: inactivity / time-box settings as you want (paid plans).
- [ ] Storage: buckets `avatars` and `trip-covers` show **Private**; file size limits 512 KB / 1 MB; allowed type `image/jpeg`; no other buckets public.
- [ ] Database > Roles: `authenticated` statement timeout (default 8 s) unchanged.
- [ ] API settings: "Exposed schemas" only `public`; Data API max rows 1 000.
- [ ] Project > Billing/Usage: confirm you are on the free tier and note the limits (database 500 MB, storage 1 GB, 50 000 monthly active users, 5 GB egress).
- [ ] Backups: free tier has no point-in-time recovery; export or schedule your own backup before real users.
- [ ] Logs: Auth, API and Storage logs are retained briefly; no secrets are written by the app.
