# TripMate — Security and Privacy Architecture

Status: **Proposed (v0.1) — pending approval.** Design only.

TripMate stores accounts and financial records among groups of friends. The security goal is simple: **a user can see and change only what they are authorized to, and nobody can silently alter financial history.**

---

## 1. Threat model (what we defend against)

| Threat | Example | Primary defence |
|---|---|---|
| Unauthorized trip access | Guessing a trip id to read someone else's expenses | RLS + API membership check; 404 for non-members |
| Privilege escalation | Member trying to remove an admin or confirm someone else's repayment | Role/ownership checks in API **and** write functions |
| Tampered financial data | Client sends shares that don't add up, or edits a confirmed repayment | Server recomputes shares; DB sum constraints; state machine |
| Silent history rewriting | Editing an expense to hide something | Append-only revisions + activity log |
| Invite abuse | Brute-forcing or reusing invite links | 256-bit random tokens, hashed storage, expiry, max uses, revocation, rate limits |
| Credential attacks | Credential stuffing, weak passwords | Managed Auth, rate limits, strong-password rule, breach-password check where available |
| Data leakage via files | Public receipt URLs | Private buckets, signed short-lived URLs |
| Injection / XSS | Malicious text in titles/notes | Parameterised queries, Zod validation, text rendered as plain text, no HTML rendering |
| Secret leakage | Service key in app bundle or Git | Secrets only in server-side stores; `.env` ignored; secret scanning in CI |
| API abuse / cost abuse | Scripted flooding; AI/OCR spam | Rate limits, per-user quotas |
| Lost data | Bad migration, accidental deletion | Backups, soft deletes, migrations in CI, staging first |

---

## 2. Authentication

| Topic | Design |
|---|---|
| Provider | Supabase Auth (managed). No custom password handling in TripMate code. |
| Methods at launch | Email + password, Google sign-in. Phone OTP deferred (SMS cost/DLT; Q-2). |
| Password storage | Hashed (bcrypt) by the Auth service; TripMate never sees or stores plaintext. |
| Sessions | Short-lived JWT access token (~1 hour) + rotating refresh token. Refresh reuse detection enabled. |
| Token storage | Mobile: OS secure storage (Keychain/Keystore via SecureStore). Web: Auth library's browser storage; strict CSP to limit XSS exposure. |
| Email verification | Required before the account can create/join trips (prevents impersonation by typing someone else's email). |
| Password reset | Via Auth email flow; tokens single-use and short-lived. |
| Logout | Clears local session, revokes refresh token. "Log out everywhere" in settings. |
| Rate limiting | Provided by Auth for sign-in/up/reset; additional API limits (see API_DESIGN §4). |

---

## 3. Authorization

Three layers, so one mistake cannot expose data:

1. **API layer:** verifies JWT, loads user id, checks membership/role/ownership, validates input.
2. **Write functions:** re-check membership and role using the verified actor id passed in; they are executable only by the server credential, not by `anon` or `authenticated` clients.
3. **RLS on every table:** reads restricted to the data a user may see.

### 3.1 Resource-based rules

- A trip's data (members, expenses, payers, splits, repayments, budgets, itinerary, activity, attachments) is visible only to **active members** of that trip: `is_trip_member(trip_id)` (a `SECURITY DEFINER`, `STABLE` helper with a fixed `search_path`).
- `personal` expenses are visible **only to their creator**; no other member, including admins, can read them, and they never enter group totals.
- Admin-only actions use `is_trip_admin(trip_id)`.
- A user cannot read other users' profiles except `display_name` and `avatar` of people who share an active trip with them (a view limits columns; **`upi_id` is visible only to members of a shared trip**, since it's needed to pay them).
- Removed/left members lose access to the trip's data (Q-7: they can optionally keep read-only access to their own settlement summary if you want; default is no access).
- `trip_invites.token_hash` is never exposed to clients; the public preview endpoint returns only non-financial trip info.

### 3.2 Table grants

| Table group | `authenticated` clients may | Writes happen via |
|---|---|---|
| `profiles` | SELECT (limited), UPDATE own non-sensitive fields | API / direct (own row only) |
| Trips, members, invites, expenses, payers, splits, revisions, repayments, budgets, itinerary, attachments, activity | **SELECT only** (RLS-filtered) | API → write functions (service credential) |
| `activity_log`, `expense_revisions` | SELECT only | Append-only; no UPDATE/DELETE for any app role |
| `notifications` | SELECT, UPDATE `read_at` on own rows | API |

### 3.3 Financial-edit protection
- Confirmed repayments are terminal; no endpoint modifies them.
- Expense edits require `expectedVersion`; every edit stores a full snapshot revision with actor and time.
- Deleted expenses are soft-deleted and restorable by admin/creator; deletion and restoration are logged.
- Only the receiver can confirm; only the payer (or admin) can mark paid.
- Last-admin protection prevents orphaned trips.

---

### 3.4 Database functions (ADR-032, approved 2026-11-18)

For ordinary signed-in operations (creating trips, and later changing members, edits and so on) TripMate uses **database functions that run inside Postgres and decide for themselves who is calling**, instead of a server holding a Supabase secret key. This supersedes the "write functions callable only by the service credential" wording in §3 and §3.2 for trips and members. The layers are now:

1. **Row-Level Security** on every table (reads limited to what a person may see).
2. **No direct write permissions** for signed-in users (and none at all for signed-out visitors).
3. **Functions** callable only by signed-in users that identify the caller with `auth.uid()`, check membership/role/ownership, pin `search_path`, and make each change atomically.
4. **An automatic audit** (`supabase/tests/security-audit.test.ts`) that fails if any migration breaks these rules, including an explicit allow-list of functions a signed-in user may run.

**Administrator checks (M3.3):** role-restricted functions (`update_trip`, `set_trip_archived`) look up the caller's role with an internal helper (`trip_role_of`) that only counts ACTIVE members and that the app cannot call. A person who is not on the trip, or a trip that does not exist, always gets the same `trip_not_found` answer, so trip existence is never revealed; a member who is not an administrator gets `not_admin`. Edits take a row lock and check the caller's expected version in the same transaction, so a stale edit can never overwrite a newer one. Archived trips are read-only. The two functions were added to the audit allow-list as a deliberate review step.

**Member management (M3.4 step b):** six more functions (`list_trip_members`, `add_guest_member`, `rename_guest_member`, `set_member_role`, `remove_member`, `leave_trip`) follow the same rules, and share one internal helper (`member_change_context`, not callable by the app) that checks the caller, locks the trip, re-checks membership under the lock, and refuses archived trips (except leaving). No function takes a user id: the caller is only ever `auth.uid()`. A member id from another trip is refused. **At least one active, signed-up administrator always remains**, enforced twice (the functions, and a deferred trigger on `trip_members` as a backstop); guests can never be administrators (a table rule). Nothing is deleted: removing or leaving only changes status and `left_at`. Every change writes one row to the **append-only** `trip_member_events` table (no role can insert, update, delete or truncate it directly; a trigger refuses edits and deletes even for the database owner, except the automatic clean-up if a whole trip is removed). `list_trip_members` returns a former member's name and dates but **not their user id or role**. Residual: a current member can still read the raw `trip_members` rows of their own trip (including former members' user ids and roles) through the database's row-level security; the app does not ask for them. ADR-047 makes it mandatory that M5 blocks removal/leaving with an outstanding balance.

**Invitations and join requests (M3.5, approval-based, ADR-059):** `create_invite`, `list_trip_invites` and `revoke_invite` reuse the member-change helper (administrator of an active trip, trip locked, archived refused); creating a link **replaces** the previous one of its kind. **A link never makes anyone a member.** `request_to_join` (signed in) only records a pending request; the requester has no membership row, so every existing row-level security rule keeps the trip, its people and (later) its money hidden from them (tested for every trip function). Only `decide_join_request` (an active administrator, trip locked, request locked, everything re-checked: still pending, trip active, requester's profile, the 50-member limit, the friend's place still free) adds a person, in the same transaction, with the approving administrator as the audit actor; two administrators acting at once cannot create two memberships. Expiry, revocation or replacement stop new requests but never delete or invalidate a request already made. One request per account per link (a rejected person needs the replacement link), one pending request per account per trip, one pending claim per guest, and at most 50 waiting requests per trip bound abuse. **`preview_invite` is the only function in the project callable by signed-out visitors**: it checks the token's format and SHA-256 hash, expiry, cancellation and trip state (and that a friend's link is unused), and returns at most one row of eight fixed public facts (no ids, money, people or hashes); every unusable token gives the identical empty answer, and the security audit holds it to an explicit signed-out allow-list and a fixed return shape. Tokens are 256 bits, stored only as SHA-256, shown once (to share it again an administrator replaces the link), never logged, and never put in a URL the app requests or in any error text; `list_join_requests` returns names and times, never user ids. The invitations and requests tables have no grants at all. **Mandatory before public deployment (ADR-054): edge rate limiting on `preview_invite` and `request_to_join`; the database has none.** Residual: the token travels in the page address of an invitation link (`/join/<token>`) and a signed-out visitor's browser keeps it for up to an hour (in local storage) so they can return after signing in; it is cleared as soon as they have asked or the link proves invalid.

**Recoverable general-link token in Supabase Vault (ADR-061/062).** Copy link needs the original token, so the *general* link's token (only that one) is kept as an encrypted Vault secret; the invitation row holds only the secret's id and the SHA-256 hash. Controls: (1) the `vault` schema, `vault.secrets` and `vault.decrypted_secrets` are not readable or writable by `anon` or `authenticated` (the migration refuses to run if they are, and the security audit and `verify` queries re-check it); (2) the only function that returns a decrypted token is `get_general_invite_link`, which is `SECURITY DEFINER` with `search_path = ''`, derives the caller from `auth.uid()`, requires an **active administrator** of the trip, returns nothing for revoked, expired or archived-trip links, and returns a token only if its SHA-256 equals the stored hash; execute is granted to `authenticated` only; (3) `create_invite`, `revoke_invite` and the clean-up trigger are the only other functions that touch the Vault and are covered by an audit allow-list; (4) revoking (and making a new link after expiry, and deleting an invitation or trip) deletes the secret; (5) friend claim links are never stored; (6) no function raises a notice or an error containing a token. **Residual risks:** anyone with Supabase **dashboard / service-role** access can read Vault secrets (that is true of every secret in the project; keep those keys private); a leaked live link still only lets someone *request* to join (an administrator approves each request; at most 50 wait per trip) and it expires within 1 to 30 days; the local test engine uses a stand-in for Vault, so real encryption and permissions are verified live (Step 14).

**Expenses (M5 design, ADR-063; not built yet).** Money changes are database functions that authenticate with `auth.uid()`, verify active membership and role (administrator on any expense, a member only on their own), lock the trip and then the expense, check the expected version, and write in one transaction; the database derives equal splits and constraints verify the sums at commit. Reads are direct under row-level security for ACTIVE members only. `trip_member_balances` checks the caller and active membership itself (never relying on row-level security) and is granted to signed-in users only. Guards are enforced twice: preflight errors in the functions, and triggers on `trip_members` (ADR-047, no leaving or removal with a non-zero balance) and `trips` (ADR-043, no date change that strands an expense). Rule I-1 keeps every former member at a zero balance, evaluated on the complete resulting ledger. Expense history is append-only (no write rights, no write policies, a trigger), readable only by active members, and holds member ids and amounts but no user ids, emails or names. **Split methods and history (Checkpoint 5):** the app sends only the method and each person's typed value; the database parses them strictly (exactly the participants, whole numbers in range), derives the shares and verifies at save time (a deferred trigger) that no path stored shares it did not derive; the new internal functions are not callable by the app; the history is read-only for the app (no write right, no write policy, append-only trigger), readable by active members only, and holds member ids and amounts, never names or account ids. **Residual:** a change made by direct SQL outside the functions is not serialised by the triggers; rate limiting (ADR-054) is still required before public deployment and, with no API, must live in the write functions or at an edge proxy.

The service-role / secret key is **not used anywhere**. It may be introduced only for a specific trusted backend operation that genuinely needs elevated privileges, with a written justification and the owner's approval (see the ADR-032 conditions and checklist in the decisions log). It must never appear in the frontend, mobile app, public repository or any `EXPO_PUBLIC_` variable.

## 4. Input validation and sanitisation

- Every request body/query is validated by a strict Zod schema (types, lengths, ranges, enums, safe-integer money, UUID format). Unknown fields are rejected.
- Titles/notes/names have length limits; control characters stripped; **output is always rendered as text** (no `dangerouslySetInnerHTML`, no Markdown/HTML rendering of user content).
- UPI ID checked against a conservative pattern before being placed in a deep link, and URL-encoded when building it.
- Uploads: MIME allow-list (JPEG, PNG, WebP, PDF), ≤ 5 MB, content type verified server-side, random file names (user-supplied names never used as paths).
- All SQL parameterised; dynamic identifiers never built from user input.
- Web: Content-Security-Policy, `X-Content-Type-Options`, `Referrer-Policy`, frame protection (`frame-ancestors 'none'`), HSTS, CORS restricted to the TripMate web origin(s).

---

## 5. File and receipt security

- Buckets are **private**. Object path: `{tripId}/{ownerMemberId}/{uuid}.{ext}`.
- Storage policies mirror trip membership: only active members of the trip can read; only the uploader (or admin) can delete.
- Downloads use signed URLs valid for ~60 seconds; upload URLs are single-use.
- Clients compress/resize images before upload; EXIF location data stripped client-side.
- On expense/trip deletion or account deletion, related files are queued for removal.

---

## 6. Secrets management

| Secret | Where it lives | Never in |
|---|---|---|
| Supabase URL + anon key | Public client config (safe by design; protected by RLS) | — |
| Supabase **service-role / secret key** | **Not used.** If ever needed (ADR-032 condition 7): a trusted backend's own secret store only | Client code, Git, logs, `EXPO_PUBLIC_` variables, chat |
| Google OAuth client secret | Supabase Auth config | Git |
| Sentry DSN | Public-ish client config; auth token only in CI | Git |
| AI / OCR API keys (later) | Edge Function secrets | Client code |
| CI/CD tokens (EAS, Vercel, Supabase) | GitHub encrypted secrets | Repository |

Rules: `.env*` files ignored by Git; a committed `.env.example` documents variable **names** only; each environment (dev/staging/prod) has distinct credentials; secret scanning (GitHub secret scanning/gitleaks) runs in CI; rotate keys immediately if exposed.

---

## 7. Privacy and data protection

- **Data minimisation:** collect name, email, optional photo, optional UPI ID. No contacts access, no precise location in MVP, no payment credentials ever.
- **Transparency among members:** by design (rule 8), all members of a trip see that trip's shared financial records. Users are told this at trip creation/join.
- **UPI ID:** optional, visible only to co-members, never logged.
- **Account deletion** (required by app stores and good practice): the profile is anonymised and `trip_members.user_id` detached so the person becomes "Former member" in others' records. Other members' ledgers remain correct and intact. Personal expenses and uploaded files are deleted; revisions of shared expenses keep the anonymised actor.
- **Data export:** a user can request their data (later milestone).
- **Regulatory awareness:** users are in India, so the Digital Personal Data Protection Act, 2023 applies in principle: clear consent and privacy notice, purpose limitation, deletion on request, breach response plan. A privacy policy and terms are required before public launch and should be reviewed by a qualified person; this document is not legal advice.
- **Data location:** Supabase region chosen for latency to India (e.g. Mumbai if available; verify) — Q-9.
- **Logs:** no tokens, passwords, UPI IDs, or receipt contents.
- **AI/OCR (later):** only data the asking user could already read is sent to the provider; users are informed; provider data-retention settings reviewed before launch.

---

## 8. Audit and accountability

- `expense_revisions`: full snapshot per change (who, when, what).
- `activity_log`: who did what, written in the same transaction as the change.
- Both are append-only at the database permission level.
- `repayments` retain `paid_at`, `confirmed_at`, `cancelled_at` plus actor ids in the activity log.
- Admin actions (add/rename guest, role change, remove, leave) are logged in the append-only `trip_member_events` table (M3.4 step b), with the acting and affected member ids and old/new values.

---

## 9. Operational security

- Production and staging are **separate projects** with separate keys and data. No production data in dev.
- Migrations reviewed in pull requests and applied to staging before production.
- Dependency updates automated (Dependabot) and audited in CI (`npm audit` equivalent).
- Least privilege on every CI token; production deploys only from the `main` branch.
- Error responses never reveal stack traces, SQL, or internal ids beyond the request id.
- Incident basics: Sentry alerts, key rotation checklist, backup restore procedure documented and tested **before** launch.

---

## 10. Security test plan (to be implemented with each milestone)

| Test | Milestone |
|---|---|
| User B cannot read or write User A's trip (pgTAP + API tests) | Trips |
| Non-admin cannot remove members/change roles | Members |
| Expired/revoked/over-used invite is rejected; token not stored in plaintext | Invites |
| Member cannot edit another member's expense (if "own only") | Expenses |
| Personal expense invisible to others, excluded from balances | Expenses |
| Direct client INSERT/UPDATE on financial tables is denied | Expenses |
| Only receiver can confirm; repeat confirm doesn't double-apply | Repayments |
| Stale `expectedVersion` returns 409 and does not overwrite | Expenses |
| Receipt URL of another trip is inaccessible; URLs expire | Receipts |
| Rate limits trigger 429 | Hardening |
| CSP/headers present on the web build | Deployment |

---

## 11. Known residual risks (accepted for MVP)

- Members of a trip can see each other's shared financial records and (co-members') UPI IDs — intended.
- A member can mark a repayment **Paid** without actually paying; mitigated by the receiver's explicit **Confirm** step and the Paid/Confirmed distinction.
- Email-only sign-up allows throwaway accounts; mitigated by email verification and invite-based joining.
- No MFA at launch (can be enabled later via Supabase Auth).

> **M7 (ADR-066, built and tested locally in migration #12, which has since been applied to live Supabase and verified, Checkpoint 2):** repayment writes follow the M5 pattern (SECURITY DEFINER, `search_path = ''`, `auth.uid()`, `authenticated` only, trip lock then repayment then reversal row, state-machine, reversal, append-only and pending-item triggers as an independent second layer, SELECT-only RLS for active members, member ids only in the audit table). Three identities are kept apart: the **authenticated actor**, the **represented participant** (`requested_for`, immutable, one of the two parties) and the **counterparty** (derived). Guest proxies follow D6 strictly (R1–R4b): no admin ever acts on both sides, and an eligible proxy must be used before any override. Only `counterparty_unresponsive` is an executable override category in migration #12; `counterparty_account_inaccessible` is deferred (V1) and never proven by `user_id IS NULL` alone. Overrides need a second independent admin, re-checked at approval; one admin never approves their own proposal. Clocks are database time only. UPI is deferred (D7): `profiles.upi_id` stays owner-only. ADR-054 rate limiting remains outstanding. See `M7_REPAYMENTS_DESIGN.md` sections 4, 11 and 14.


---

## Repayments: no admin acts on both sides (clarified, ADR-070)
The Participant rule and R4a/R4b are enforced on the proxy SIDE as well as on the recorder, requester and parties: an admin who has already acted for one party of a repayment (for example confirmed for a guest receiver) cannot later represent the opposite party in a correction request or answer. Enforced in the reversal guard trigger (migration #13, pending live application) and previewed in the app. Acting again for the same guest is allowed.


---

## M8 privacy and security rules (local implementation; live verification pending)

- **Private personal expenses:** readable only by their creator through row-level security on the expense, its payers, its shares and its history; an admin cannot read, change or delete them; they never enter a shared balance, settlement or shared Insights; the trip-date guard ignores them so no error can reveal one; and the update, delete and restore functions answer another person's private expense exactly like a nonexistent id (`expense_not_found`), so a guessed id reveals nothing (final review). The in-app trip total counts shared expenses only, so it does not differ per person. A client-supplied expense id that is already in use answers `expense_id_taken` for any expense (UUID occupancy detection only: no content, trip, owner or scope is revealed); creating a shared expense neither treats a private expense as its retry nor counts other people's private expenses against the expense limit. Profile photos follow ACTIVE memberships (archived trips keep access until someone leaves) and the avatars migration stops if an unrelated permissive Storage policy could open the bucket. A personal budget is readable only by its owner. Category budgets are readable by active members and set by admins.
- **Owner attestation:** allowed only to the sole account holder of a trip that has never had a second account holder, checked under the trip lock and again by guard triggers; always labelled as recorded by the owner; the permanent marker (`trip_collaboration`) cannot be written or removed by the app and is set by a trigger on every membership path; it is never restored by removing people; a guest claim never converts an attested payment. The collaborative rules (R1 to R4b, ADR-070) are unchanged.
- **Profile photos:** a private bucket, own-folder writes, reads for the owner and people sharing an active trip, no anonymous access, JPEG and 512 KB limits, `avatar_path` bound to the owner's folder, short-lived signed links never stored, EXIF removed by re-encoding on the device. No service-role key is used anywhere.
- **Release gate (unchanged):** ADR-054 rate limiting, consistent-snapshot evaluation, account deletion, legal pages, backups and deployment remain mandatory before external users. **Dependency advisories:** the critical `cross-spawn` advisory (GHSA-ghv9-86vm-4v8m, 7.0.0 to 7.0.6, Windows batch-file command injection; Expo CLI build tooling only) is fixed by a narrow lock-file update to 7.1.2 (clean `npm ci` verified); three moderate `minimatch` advisories (GHSA-g3hv-75wg-m249, via `@expo/fingerprint`, build tooling) remain because the only fix is a breaking Expo downgrade.

## M8.1 privacy and security rules (local; live verification pending)

Legal acceptance is enforced server-side per version (ADR-077) and cannot be bypassed by a sign-in method. Google sign-in uses PKCE and trusts only its own redirect address; no Google secret or service key is in the app. The data download is filtered in core so it cannot contain others' private data or identifiers. Local database dumps contain Auth password hashes: store them outside Git, encrypted, and delete them when done. Account deletion is designed but NOT built; see the threat model in `ACCOUNT_DELETION_ARCHITECTURE.md`.
