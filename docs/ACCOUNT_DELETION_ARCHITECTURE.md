# Account deletion: architecture proposal (FOR APPROVAL)

Status: **PROPOSAL. Nothing in this document is implemented.** No destructive deletion exists in the app or the database. Date: 2026-12-02.
Needs the owner's decision on the points in section 9 before any code is written. Not legal advice; see `DPDP_AND_STORE_REQUIREMENTS.md` for the legal and store background and `CHILDREN_AND_FAMILY_PRIVACY.md` for guest data.

## 1. Why this is hard here (what the schema actually does)

Reviewed from the migrations (#1 to #18), not assumed:

| Fact | Consequence for deletion |
|---|---|
| `profiles.id` references `auth.users(id)` **on delete cascade** | Deleting the Auth user tries to delete the profile. |
| `trips.created_by` is `NOT NULL references profiles(id)` with **no cascade**; `trip_members.user_id` and `trip_join_requests.user_id` also reference `profiles(id)` with no cascade | A plain "delete the Auth user" **fails** while the person owns trips or is a member. The database refuses it. We must define the path ourselves. |
| Everything financial (expenses, payers, splits, repayments, reversals, events, revisions, budgets) points at **`trip_members` rows**, not at users | Financial history is already one step removed from the account. If the member row stays, the history stays intact. |
| `trip_members` rows are never deleted; leaving sets `status = 'left'` and the row keeps `display_name` | A "former member" representation already exists and is shown as "Former members" to the others. |
| `expense_revisions`, `repayment_events`, `trip_member_events` are **append-only** (triggers refuse update/delete) | Private-expense revisions (which copy title and notes) cannot be removed by ordinary SQL. Deletion needs a narrowly scoped, audited exemption. |
| `trip_collaboration` is a permanent marker (ADR-066/#16) | Must survive deletion unchanged. Deleting an account never un-collaborates a trip. |
| Private expenses and budgets are readable only by their creator (#15) | They contain only the deleter's own data, so they can be hard-deleted without touching anyone else. |
| Profile photos are Storage objects under `avatars/<user id>/` | The file bytes are **not** in the database; they need an explicit Storage delete. |
| `create_invite`/join requests carry tokens and member ids | Pending ones can simply be revoked/removed. |

## 2. Principles

1. Deleting **my** account may remove **my** data. It may never delete, rewrite or hide **other people's** financial history. Shared expenses and repayments are the records of everyone on the trip.
2. Shared records keep **amounts, dates, categories and who-owes-whom**, but lose the person's identity: their member becomes **"Deleted account"** (a pseudonymised former member).
3. No new financial-authorisation bypass. A deleted member can never act, be acted on, or be impersonated. Existing ADR-066 and ADR-070 rules keep working unchanged.
4. Privileged work happens **only on a trusted server** with a short-lived, single-purpose credential. The app and website never hold a service-role key.
5. Every step is idempotent and re-runnable, so a crash in the middle is recovered by running it again.
6. A balance never blocks deletion forever; it is surfaced, explained and escalated (section 6).

## 3. Proposed lifecycle

States of a request (`account_deletion_requests`, new table, one row per account; the person can read only their own row):

`requested -> cooling_off -> executing -> completed`, with `cancelled` (by the person, during cooling-off) and `failed_retry` (a step failed; will be retried).

1. **Initiate (in the app, authenticated).** Profile, then Privacy and data, then Delete account.
   - **Recent authentication:** the person must re-enter their password (or re-authenticate with Google) within the last 5 minutes. The database function checks the session's `auth_time`/`iat`; an old session is refused.
   - **Preview before confirming:** the app calls a read-only `deletion_preview()` that lists: trips owned, trips where they are the only admin, non-zero balances, pending repayments/corrections, number of private expenses and budgets, photo yes/no.
   - **Explicit confirmation:** the person types a confirmation word; the button is disabled until they do.
   - `request_account_deletion()` records the request for `auth.uid()` only (never takes a user id as input) and returns the cooling-off end.
2. **Immediate access lock (still reversible).** On request the account is marked `deletion_pending`: protected creates are refused (same trigger point as #18) and the app shows "Your account is scheduled for deletion. Cancel". Sign-in still works so the person can cancel. *Open decision D2: cooling-off length (proposed 7 days, to be confirmed).*
3. **Execute (trusted server job).** A scheduled Supabase Edge Function using a service-role secret kept in the function's environment, calling **one** database function `execute_account_deletion(user_id)` that is granted only to that role. Steps, each idempotent:
   1. Resolve **sole-admin / ownership** (section 5); abort to `failed_retry` with a reason if unresolved.
   2. Delete the person's **private expenses and their revisions**, and **private budgets** (the only place the append-only exemption is used: a `security definer` function that sets a transaction-local flag the append-only triggers honour for rows where the expense scope is `personal` and creator is this member; unit-tested to refuse anything else).
   3. Remove **pending invitations they created** and **their pending join requests**.
   4. **Pseudonymise** each of their `trip_members` rows: `user_id := null`, `display_name := 'Deleted account'`, `status := 'left'` if not already, mark `deleted_account := true` (new column, set once). Their member id, and therefore every shared expense, share, repayment and event, is untouched.
   5. Make `trips.created_by` nullable (migration) and set it to null for trips they created; the UI already shows "Created by a former member".
   6. Delete the **profile photo object** from Storage, then the `profiles` row.
   7. Delete the **Auth user** with the Auth admin API. This revokes the account; see section 4 for tokens.
   8. Mark the request `completed` and keep a **minimal tombstone**: request id, hashed user id, timestamps, outcome. No email, no name.
4. **Idempotence and recovery.** Each step checks its own end state first. A failed run leaves `failed_retry`; the job retries with back-off and alerts the owner after N failures. Because the Auth user is deleted **last**, a partial run never leaves a person unable to sign in to see what happened.
5. **Backups.** Deleted data remains in the platform's backups until they roll off (free plan: none are provided by Supabase; see the M8.1 plan for our own local dumps, which **do contain personal data and must be treated as secret and deleted on a schedule**). The privacy notice must state the backup retention window. *Open decision D6.*

## 4. Tokens and access after deletion

- Deleting the Auth user invalidates its refresh tokens. Access tokens (JWTs) already issued stay cryptographically valid until they expire (default one hour) and Supabase does not check the user's existence on each request.
- Mitigation inside the database: every protected function and trigger resolves the caller to a **live** `profiles` row; once the profile is gone, `auth.uid()` matches no member, so no read or write succeeds. For the narrow window before the profile row is deleted, the `deletion_pending` flag already refuses creates.
- The device clears its local session when the next call fails with an auth error (existing behaviour).

## 5. Ownership and sole-admin responsibilities

| Situation | Proposed rule |
|---|---|
| Person is the **only admin** of a trip with other active account holders | Execution pauses (`failed_retry`, reason `needs_admin_transfer`). The person is told in the preview to make someone else admin first. After the cooling-off ends we **do not** silently promote anyone. If it is still unresolved after a further grace period, the oldest active member by join date is offered admin and the trip is flagged; *Open decision D3*. |
| Trip has **only guests** besides the deleter (an owner-managed family trip) | There is no one to take over. *Open decision D4*: either (a) delete the whole trip, because no one other than the deleter has an account on it, or (b) keep it archived. Recommended **(a)**, after the preview says so clearly: the guests have no account and cannot be reached, and the owner is the only person who controls that data. |
| Solo trip | Deleted with the person's data (it is wholly theirs). |
| Person is a member (not admin) | Only their own member row is pseudonymised. |

## 6. Balances, pending repayments and corrections (never indefinitely blocking)

- **Non-zero balance:** does **not** block. The preview states the amount and who it is with. After deletion the member stays as "Deleted account" with the same balance; others still see what they paid and owe.
- **Pending repayments/corrections involving the deleter:** at execution, repayments still *pending* are **cancelled** by the system with reason "account deleted" (a normal terminal status that moves no balance, recorded as an event by a system actor). Open reversals (ADR-070) are **withdrawn** the same way. Confirmed repayments and applied reversals are history and stay.
- **Money that can no longer be settled** (a counterparty is now a deleted account): the deferred reversal category `counterparty_account_inaccessible` was reserved for exactly this. **This proposal does not activate it.** It recommends, for decision D5, that an independent admin of the trip may record a **write-off note** only through an explicitly approved, narrow function that cannot change anyone's balance except to close a balance with a deleted member to zero by mutual-looking, fully evented, reversible adjustment. Until D5 is decided, balances with a deleted member simply remain visible and the other members settle among themselves outside the app.
- No financial authorisation is added: the deleted member never acts, and an admin still cannot act for an account holder (ADR-070 unchanged).

## 7. Retention matrix (proposal; durations are **decisions for the owner**, not facts)

| Data | On deletion | Why / basis |
|---|---|---|
| Auth identity, email, password hash, Google identity | Deleted | Not needed once the account is gone |
| Profile (name, UPI ID, currency, theme, photo path) and the photo file | Deleted | Personal, no shared interest |
| Private expenses and revisions, private budgets | Deleted | Visible only to the person; no one else's record |
| Optional consents; legal acceptances | Acceptances kept as a **hashed-user tombstone** only to prove a past acceptance if challenged, for a period to be set (D7); optional consents deleted | Proof of consent obligation vs minimisation |
| Shared expenses, splits, payers | **Kept**, person shown as "Deleted account" | Other members' financial history |
| Repayments and events (confirmed) | **Kept**, same pseudonym | Same; ADR-066/070 audit trail |
| Pending repayments/reversals involving them | Cancelled/withdrawn by system | Cannot be answered by a deleted account |
| Trip membership history | Kept, pseudonymised | Needed to explain balances |
| Permanent collaborative marker | **Kept unchanged** | ADR-066 |
| Invitation tokens / join requests by them | Deleted | Short-lived and personal |
| Deletion tombstone (hash, times, outcome) | Kept for a period to be set (D7) | Evidence that the request was honoured |
| Server logs | Per platform; one-year processing-log rule applies from May 2027 | DPDP Rule 8(3) (scheduled) |
| Backups | Persist until they roll off, then gone | State this in the notice (D6) |

## 8. Threat model

| Threat | Mitigation |
|---|---|
| Someone with a stolen session deletes the account | Recent-authentication requirement, confirmation word, **cooling-off with a cancel link/e-mail**, and the notification of the request |
| Deleting **another** person's account | The request function takes no user id; it uses `auth.uid()`. The execute function is granted only to the server role and re-reads the request row. Negative tests required |
| Service-role key leakage | Key only in the Edge Function environment; never in the repo, app, website or CI logs; rotate on any doubt |
| Partial failure leaves broken state | Idempotent ordered steps; Auth user deleted last; `failed_retry` with alerting |
| Abuse of the append-only exemption to erase evidence | Flag is transaction-local, the function is the only setter, the predicate is limited to private-expense revisions of the deleting member; tested to refuse shared-expense, repayment and event rows |
| Deletion used to escape a debt | Balance stays on the pseudonymised member and stays visible; nothing is erased; the creditor keeps the record |
| Re-identification of "Deleted account" | Name and user id removed; trip context remains (it is the other members' own record). Free-text notes on **shared** expenses written by the deleter remain; the preview says so (D8) |
| Account re-created with the same email | New account, new member rows; never auto-linked to the old pseudonymised members |
| Backups resurrect data | Documented retention; restore procedure re-runs deletion for tombstoned ids |
| Race with a trip action during execution | Execution takes the same trip-row lock the member functions use, per trip |

## 9. Decisions needed from the owner

- **D1** Approve the overall approach (pseudonymise members, delete private data, trusted-server job).
- **D2** Cooling-off length (proposed 7 days) and whether the cancel path is by in-app and e-mail.
- **D3** Sole-admin policy when other account holders exist.
- **D4** Owner-managed trip with only guests left: delete the trip (recommended) or keep archived.
- **D5** Whether to ever activate `counterparty_account_inaccessible`, and the write-off rule.
- **D6** Backup retention statement and our own dump deletion schedule.
- **D7** Retention periods for acceptance and deletion tombstones.
- **D8** Whether notes on shared expenses written by the deleter are redacted or kept (recommended: kept, disclosed).
- **D9** Whether the web "delete my account" page for the stores is a form or an e-mail address (needs the real support address).

## 10. What would be built after approval (not now)

Migration at the next free migration number (#27 or later; NOT created, deferred) (`account_deletion_requests`, `deleted_account` flag, nullable `trips.created_by`, `request_account_deletion`, `cancel_account_deletion`, `deletion_preview`, `execute_account_deletion`), an Edge Function and its schedule, the in-app flow, the public deletion page, database tests for every row of section 8, and an end-to-end test on a **test project**. Apple's requirement to revoke Sign in with Apple tokens applies only if that login is added.

> **Numbering note (2026-12-07):** earlier text of this proposal called the account-deletion migration "#19". Migration #19 is now `20261203100000_trip_cover.sql` (trip covers, ADR-085) and is applied live (user-reported). Account deletion would use the next free number, #27 or later (M9 uses #20 to #26); no such migration exists and none is created while this proposal is deferred.

> **Planning data (added with M9, migrations #22 to #26):** when account deletion is designed, apply these rules: delete the person's personal packing items and their votes; anonymise or reassign shared rows they created (activities, shared packing items, tasks, polls) because the group still needs them; the planning tables' `created_by` / `updated_by` / `closed_by` columns reference `profiles` with no ON DELETE action, like `trips.created_by`, so the deletion function must handle them explicitly. The personal data export must include the person's own planning data before public production launch (requirement recorded in `docs/LEGAL_VERSIONING_BEFORE_LAUNCH.md`, section 5); it does not block the restricted portfolio demonstration.
