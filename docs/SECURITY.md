# Security overview

| Area | Approach | Details |
|---|---|---|
| Authorization | Row-level security on every table; all writes through pinned-`search_path` `SECURITY DEFINER` functions that check `auth.uid()` and membership; an automated audit test holds the list of callable functions to an explicit allow-list | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Financial integrity | Integer money, deferred sum checks, append-only history, idempotent writes, per-trip locking | [BUSINESS_LOGIC.md](BUSINESS_LOGIC.md) |
| Invitations | 256-bit tokens stored hashed, 7-day links, every join approved by an administrator | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Abuse limits | Per-account rate limits (HTTP 429) and upload quotas in the database | [RATE_LIMITING_AND_ABUSE.md](RATE_LIMITING_AND_ABUSE.md) |
| Photos | Private buckets, short-lived signed links, quotas; a server-side Edge Function checks the bytes of every upload (complete JPEG, sane dimensions, no GPS) | [PHOTO_STORAGE_SECURITY.md](PHOTO_STORAGE_SECURITY.md), [DEPLOYMENT.md](DEPLOYMENT.md) |
| Web hardening | HSTS, nosniff, referrer and permissions policies, frame denial and a Content-Security-Policy, all in `apps/app/public/_headers` and tested | [DEPLOYMENT.md](DEPLOYMENT.md) |
| Deletion | Owner-only, never for trips with collaboration history | [TRIP_DELETION.md](TRIP_DELETION.md) |
| Secrets | Publishable key only in the client; real `.env` files are git-ignored; the app refuses a secret key | [SETUP.md](SETUP.md) |
| Review and open items | Findings, residual risks and launch tasks | [SECURITY_REVIEW.md](SECURITY_REVIEW.md), [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) |

To report a vulnerability, open a private security advisory on the GitHub repository or contact the maintainer directly; please do not file a public issue.
