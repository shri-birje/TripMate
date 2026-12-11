# Supabase Setup (for Milestone M2: accounts and profiles)

You do this once. It uses only free features. **You never need your Supabase or GitHub password in the code, and you never need the secret key.** Menu names in the Supabase dashboard change occasionally; if one differs slightly, look for the closest match.

## The one rule about keys

| Key | Starts with | Where it may be used |
|---|---|---|
| **Publishable** key | `sb_publishable_` | In the app (`apps/app/.env`). It is designed to be public: it can only do what the database's security rules allow. |
| **Secret** key / `service_role` | `sb_secret_` / (a long `eyJ...` code) | **Nowhere in this project yet.** It bypasses every security rule. Never put it in the app, in Git, in chat, or in a screenshot. |

The app checks this for you: if it finds a secret key in its settings, it refuses to start and shows a warning (the key is never displayed). If you ever paste a secret key somewhere public by mistake, rotate it immediately in the Supabase dashboard (Project Settings, API Keys).

## Step 1 - Copy the publishable key

1. Open your project in the Supabase dashboard.
2. **Project Settings -> API Keys** (sometimes shown under "Data API").
3. Find **Publishable key** (`sb_publishable_...`) and click copy. Do **not** copy the "Secret" key.

## Step 2 - Put it in your local settings file

The file `apps/app/.env` already exists on your computer with the project URL filled in. It is **git-ignored**, so it will never be committed.

In the VS Code terminal (from `E:\TripMate`):

```powershell
code apps\app\.env
```

Make the last line look like this (no quotes, no spaces, your real key after the `=`), then save with Ctrl+S:

```
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxxxxxxxxxxxxxxx
```

Do not paste the key into chat. Nobody needs to see it.

## Step 3 - Check the connection (safe)

```powershell
npm run verify:supabase
```

It never prints your key. **Before Step 4** you should see `OK` for configuration and for the Auth service, and a `WARN` that the profiles table does not exist yet. That is expected.

## Step 4 - Create the profiles table

1. In VS Code open `supabase/migrations/20261118000000_profiles.sql`, select all (Ctrl+A) and copy (Ctrl+C).
2. Supabase dashboard -> **SQL Editor -> New query**, paste, click **Run**.
3. Expect "Success. No rows returned". It is safe to run again.

This creates the `profiles` table, makes a profile automatically at sign-up, and turns on the security rules (each person can read and edit only their own profile; signed-out visitors can do nothing).

## Step 5 - Tell Supabase where the website lives

Supabase puts a link in confirmation emails. It must point to your local website.

Dashboard -> **Authentication -> URL Configuration**:
- **Site URL:** `http://localhost:8081`
- **Redirect URLs:** add `http://localhost:8081/**`

(When the real website is deployed later, its address is added here too.)

## Step 6 - Check the sign-up settings

Dashboard -> **Authentication -> Sign In / Providers -> Email**:
- Leave **Confirm email** **ON** (people must prove they own the address).
- Set **Minimum password length** to **8** (the app already requires 8, letters and a number; this makes the server agree).

**Free-tier email limit:** Supabase's built-in email sender allows only a few emails per hour. If sign-up says "Too many emails were requested", wait a while. For quick local testing you may temporarily switch **Confirm email** off, but **switch it back on before real users**. `npm run verify:supabase` warns you if it is off.

## Step 7 - Verify again

```powershell
npm run verify:supabase
```

Expect `Result: PASSED`. It also proves two security facts from outside: a signed-out visitor cannot read or create profiles.

## Step 8 - Try the real thing

```powershell
npm run app:web
```

Open http://localhost:8081 and walk through:

1. **Create an account** (use an email you can open). Expect "Check your email".
2. Open the email, click the link. You return to the website.
3. **Sign in.** Expect "Hello, <your first name>".
4. **Profile and settings:** change your name, add a UPI ID, press **Save changes** (expect "Saved.").
5. Choose **Dark**, then **System**, then **Light**. The whole screen changes each time.
6. Reload the page: you stay signed in and the theme stays.
7. Open the app in a **second browser** and sign in: your theme choice appears there too.
8. **Sign out.** Typing `http://localhost:8081/profile` now sends you to sign-in.

## Step 9 - Trips (added with Milestone M3.1)

M3.1 adds a second database update. **Run it after Step 4** (it needs the profiles table).

1. In VS Code open `supabase/migrations/20261118100000_trips_and_members.sql`, select all, copy.
2. Supabase dashboard -> **SQL Editor -> New query**, paste, **Run**. Expect "Success. No rows returned". It is safe to run again.
3. Check it from the outside:

   ```powershell
   npm run verify:supabase
   ```

   Section 4 should now show `OK` for: trips and members exist and signed-out visitors are denied, nobody can insert a trip directly, and `create_trip()` cannot be run by signed-out visitors.
4. Try it: `npm run app:web`, sign in, **Create a trip** (for example *Goa Trip 2026*, *Goa, India*, start `27/12/2026`, end `30/12/2026`, budget `60000`). It should appear on Home under **Upcoming** with "1 person".
5. Privacy check: sign in as a **different** account in another browser. It must **not** see the first account's trip.

If you create a trip *before* running this update, the app says "Trips aren't set up on the server yet" instead of failing mysteriously.

## Step 10 - Edit and archive trips (added with Milestone M3.3)

M3.3 adds a third database update. **Run it after Steps 4 and 9** (it needs the trips tables).

1. In VS Code open `supabase/migrations/20261118200000_trip_edit_archive.sql`, select all, copy.
2. Supabase dashboard -> **SQL Editor -> New query**, paste, **Run**. Expect "Success. No rows returned". It is safe to run again.
3. Check it from the outside:

   ```powershell
   npm run verify:supabase
   ```

   Expect `PASSED` with **0 warnings**. Section 4 now also confirms that `update_trip()`, `set_trip_archived()` and the internal helper `trip_role_of()` cannot be run by signed-out visitors. (Before this step you will see three "not available yet" warnings, which is expected.)
4. Try it: `npm run app:web`, sign in, open a trip you created, then **Edit trip** (change the name and budget, **Save changes**), then **Archive trip** (read the confirmation, confirm). Home now shows **Archived (1)**; expand it, open the trip and **Restore trip**.
5. Privacy check: in a second browser as another account, open that trip's address and its `/edit` address. Both must say "Trip not available".

If you try to edit or archive *before* running this update, the app says "Editing trips isn't set up on the server yet" instead of failing mysteriously.

## Step 11 - People and roles (added with Milestone M3.4 step b)

M3.4 step (b) adds a fourth database update. **Run it after Step 10.**

1. In VS Code open `supabase/migrations/20261118300000_member_management.sql`, select all, copy.
2. Supabase dashboard -> **SQL Editor -> New query**, paste, **Run**. Expect "Success. No rows returned". It is safe to run again. (It adds a rule that guests can never be admins, an append-only record of membership changes, a safety net that a trip always keeps an admin, and six functions.)
3. Check it from the outside:

   ```powershell
   npm run verify:supabase
   ```

   Expect `PASSED` with **0 warnings**. Section 4 now also confirms that the six member functions and their internal helper cannot be run by signed-out visitors. (Before this step you will see seven "not available yet" warnings, which is expected.)
4. Try it: `npm run app:web`, sign in, open a trip you created. Under **People**: add a friend by name, rename them, **Remove** them (read the confirmation), then expand **Former members**. With a second admin or member you cannot create yet (invitations arrive in M3.5), the role buttons and **Leave trip** can only be tried on trips where you have another admin; the screen explains why **Leave trip** is disabled when you are the only admin.
5. If you open the trip page *before* running this update, the app says "Members aren't set up on the server yet" instead of failing mysteriously.

## Step 12 - Invitations (added with Milestone M3.5; already applied on your project)

Run `supabase/migrations/20261118400000_invitations.sql` in the SQL Editor (safe to run again). It is already applied on your project; **leave that file as it is** and continue with Step 13.

## Step 13 - Approval-based joining (the M3.5 revision)

This sixth database update changes how invitation links work: **a link only lets someone ASK to join, and an admin approves each request.** **Run it after Step 12.**

1. In VS Code open `supabase/migrations/20261123000000_join_requests.sql`, select all, copy.
2. Supabase dashboard -> **SQL Editor -> New query**, paste, **Run**. Expect "Success. No rows returned". It is safe to run again. **It cancels every invitation link made before it** (people who already joined through them stay on their trips); you then make one new link per trip.
3. Check it from the outside:

   ```powershell
   npm run verify:supabase
   ```

   Expect `PASSED` with **0 warnings**. It now confirms the three new functions are closed to signed-out visitors, that `preview_invite()` still gives an empty answer for an unknown link, and that the old `accept_invite()` **no longer exists**. (Before this step you will see four warnings, which is expected.)
4. Try it with two accounts. First account: open a trip you created, **People -> Invite people -> Create invitation link** (choose how long it lasts), **Copy link**, **Done**. Second account (a private window): open the link, see the trip's name and dates, sign in or create an account, press **Request to join**. The second account sees "Request sent" and **cannot see the trip**. First account: open **Join requests (1)**, **Approve** (read the question). Only now does the trip appear on the second account's Home screen. To test a friend's place: add a friend by name, **Manage -> Invite to claim this spot**, send that link to a third account, which asks to take the place; approve it, and the friend's place becomes that account's.
5. If you try to create a link or ask to join *before* running this update, the app says "Invitations aren't set up on the server yet".
6. **Before you put TripMate in front of real users you must add rate limiting** on the invitation preview and join-request calls (ADR-054). The database does not do it.

## Step 14 - Reusable, copyable invitation link (migration #7, Supabase Vault)

This seventh database update lets an admin **copy the trip's invitation link as often as they like** (the same link every time). The link's token is kept **encrypted in Supabase Vault** (already installed on your project). **Run it after Step 13.** Do not edit the earlier files.

1. In VS Code open `supabase/migrations/20261123100000_reusable_general_link.sql`, select all, copy.
2. Supabase dashboard -> **SQL Editor -> New query**, paste, **Run**. Expect "Success. No rows returned". If it stops with a message about the Vault, do not continue: send me the message. Existing links stay valid but **cannot be copied again** (the app says so); revoke one and create a new link to get a copyable one.
3. Check the Vault permissions yourself (read-only, changes nothing). Paste and Run; **every value must be `false`**:

   ```sql
   select has_schema_privilege('anon', 'vault', 'USAGE')                          as anon_schema,
          has_schema_privilege('authenticated', 'vault', 'USAGE')                 as signed_in_schema,
          has_table_privilege('anon', 'vault.decrypted_secrets', 'SELECT')        as anon_reads_secrets,
          has_table_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT') as signed_in_reads_secrets,
          has_table_privilege('authenticated', 'vault.secrets', 'SELECT')         as signed_in_reads_table;
   ```

   Then, also read-only, who can run the new function (expect `anon_can_run = false`, `signed_in_can_run = true`):

   ```sql
   select has_function_privilege('anon', 'public.get_general_invite_link(uuid)', 'EXECUTE')          as anon_can_run,
          has_function_privilege('authenticated', 'public.get_general_invite_link(uuid)', 'EXECUTE') as signed_in_can_run;
   ```
4. Run `npm run verify:supabase`: expect `PASSED` with **0 warnings** (it now also checks `get_general_invite_link` is closed to signed-out visitors).
5. Try it with a real admin account: **People -> Invite people -> Create invitation link**, **Done**, then press **Copy link** several times and paste each time: it is the same link. Open it in a private window to confirm it still works. **Revoke link**: Copy link disappears and the old link says it is not valid. The Vault secret is deleted too (you can confirm in the dashboard under Integrations -> Vault: no `trip-invite-...` secret remains for a revoked link).
6. Rate limiting is still required before real users (ADR-054).

## Step 15 - Expenses (M5): migrations 20261123200000, 20261124000000 and 20261124100000

Run the three files in this order in the SQL Editor (each is safe to run again; **leave the files exactly as they are**). The first two are already applied on your project; **20261124100000_expense_row_guard_updates.sql is the new one**: it makes the payer and share guards also refuse an amount-only UPDATE of a row whose member has left.

1. `npm run verify:supabase` must say `PASSED` with **0 failures and 0 warnings**. It checks the expense tables and functions from the outside. It cannot check triggers (the API never exposes trigger functions), so use the read-only SQL below for those.
2. Read-only trigger check (changes nothing; paste, Run). Expect **8 rows**; after migration #10 the definitions of `expense_payers_member_guard` and `expense_splits_member_guard` must say `BEFORE INSERT OR UPDATE ON` with no `OF` after `UPDATE`:

   ```sql
   select tgname, pg_get_triggerdef(oid) as definition
     from pg_trigger
    where not tgisinternal
      and tgname in ('trip_members_balance_guard', 'trips_dates_guard', 'trips_currency_guard', 'expenses_zz_equal_check',
                     'expense_splits_zz_equal_check', 'expense_payers_member_guard', 'expense_splits_member_guard', 'expenses_category_owner')
    order by tgname;
   ```

3. Read-only privilege check (expect `false, false, false` for the first three and `true` for the last):

   ```sql
   select has_function_privilege('anon', 'public.trips_currency_guard()', 'EXECUTE')              as anon_runs_guard,
          has_function_privilege('authenticated', 'public.expense_rows_member_guard()', 'EXECUTE') as signed_in_runs_guard,
          has_table_privilege('authenticated', 'public.expenses', 'INSERT')                         as signed_in_inserts_directly,
          has_function_privilege('authenticated', 'public.create_expense(uuid, uuid, text, bigint, date, text, text, text, uuid[], jsonb)', 'EXECUTE') as signed_in_runs_create;
   ```

## Step 16 - Exact, percentage and shares splits (M5 Checkpoint 5): migration 20261125000000

Run `supabase/migrations/20261125000000_expense_split_methods.sql` in the SQL Editor (safe to run again; leave the file as it is). It replaces the two expense write functions with versions that accept a method and typed values; **the old way of calling them keeps working**.

1. Run `npm run verify:supabase`: expect `PASSED` with **0 failures and 0 warnings** (it now also checks the new internal functions are closed to the public).
2. Read-only checks (change nothing). There must be exactly ONE `create_expense` and ONE `update_expense`, and the table must accept the four methods:

   ```sql
   select proname, pg_get_function_arguments(oid) as arguments
     from pg_proc where proname in ('create_expense', 'update_expense') and pronamespace = 'public'::regnamespace order by 1;

   select conname, pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.expenses'::regclass and conname like 'expenses_split_method%';

   select tgname from pg_trigger where not tgisinternal and tgname in ('expenses_zz_split_inputs_check', 'expense_splits_zz_split_inputs_check') order by 1;
   ```

   Expect each function once (ending in `p_split_inputs jsonb DEFAULT NULL::jsonb`), the constraint `expenses_split_method_values` (and no `expenses_split_method_equal_only`), and both triggers.
3. Privilege check (expect `false, false, false, true`):

   ```sql
   select has_function_privilege('anon', 'public.allocate_weighted(bigint, uuid[], bigint[])', 'EXECUTE')                     as anon_runs_allocator,
          has_function_privilege('authenticated', 'public.expense_derive_shares(text, bigint, uuid[], bigint[])', 'EXECUTE')  as signed_in_runs_derive,
          has_function_privilege('anon', 'public.create_expense(uuid, uuid, text, bigint, date, text, text, text, uuid[], jsonb, jsonb)', 'EXECUTE') as anon_runs_create,
          has_function_privilege('authenticated', 'public.create_expense(uuid, uuid, text, bigint, date, text, text, text, uuid[], jsonb, jsonb)', 'EXECUTE') as signed_in_runs_create;
   ```

4. Try it in the app: add an expense with Percentages (for example 50, 30, 20), open it (it shows the percentages and the stored amounts), edit it to Shares, and open History to see both changes.

## Step 17 - Repayments and reversals (M7 Checkpoint 2): migration 20261126000000

**Status: DONE on the live project. Migration #12 was applied, all seven read-only checks passed, and `npm run verify:supabase` reported 0 failures and 0 warnings. Do not apply it again.** The steps below are kept for a fresh project. The migration is safe to run again; leave the file as it is.

**What it does:** adds the tables `repayments`, `repayment_reversals` and `repayment_events`; ten functions (`create_repayment`, `confirm_repayment`, `reject_repayment`, `cancel_repayment`, `request_reversal`, `respond_reversal`, `withdraw_reversal`, `remind_reversal`, `propose_override`, `decide_override`); the helper functions and triggers; replaces ONE existing function (`member_net_minor`, same signature, same privileges, so the balance protections of ADR-047 and Rule I-1 keep working); and recreates `trip_member_balances` with two extra columns (`sent_minor`, `received_minor`; the app reads columns by name, so the Balances screen keeps working). It does not change migrations 1 to 11 and does not touch your data.

1. Open the Supabase SQL Editor, paste the whole content of `supabase/migrations/20261126000000_repayments.sql`, and run it. Expect **"Success. No rows returned"**. If it says an earlier migration must be applied first, apply that one (Steps 1 to 16) and run this again.
2. Run `npm run verify:supabase`: expect `PASSED` with **0 failures and 0 warnings** (it now also checks that the ten functions, the helpers and the three tables are closed to signed-out visitors).
3. Read-only checks (change nothing). Run them one at a time.

   a. Exactly one version of each of the ten functions (expect 10 rows, each `count = 1`):

   ```sql
   select proname, count(*) as versions
     from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('create_repayment', 'confirm_repayment', 'reject_repayment', 'cancel_repayment', 'request_reversal',
                      'respond_reversal', 'withdraw_reversal', 'remind_reversal', 'propose_override', 'decide_override')
    group by proname order by proname;
   ```

   b. The three tables exist and row-level security is ON (expect three rows, all `true`):

   ```sql
   select relname, relrowsecurity from pg_class
    where relnamespace = 'public'::regnamespace and relname in ('repayments', 'repayment_reversals', 'repayment_events') order by relname;
   ```

   c. **Only `counterparty_unresponsive` is allowed as an override category** (expect one row, and the text must contain `counterparty_unresponsive` and NOT `counterparty_account_inaccessible`):

   ```sql
   select pg_get_constraintdef(oid) from pg_constraint where conname = 'repayment_reversals_override_category';
   ```

   d. The triggers (expect 8 rows):

   ```sql
   select tgname from pg_trigger
    where not tgisinternal and tgname in ('repayments_zz_guard', 'repayments_zz_i1', 'repayment_reversals_zz_guard', 'repayment_reversals_zz_i1',
          'repayment_events_no_change', 'repayment_events_no_truncate', 'repayment_events_zz_check', 'trip_members_a_repayment_pending_guard')
    order by 1;
   ```

   e. The balances function has the two new columns (expect text that contains `sent_minor` and `received_minor`):

   ```sql
   select pg_get_function_result('public.trip_member_balances(uuid)'::regprocedure);
   ```

   f. Privileges (expect `true, false, false, false`: signed-in users can run `create_repayment`; nobody outside can run the capacity helper, the net helper, or anything as signed-out):

   ```sql
   select has_function_privilege('authenticated', 'public.create_repayment(uuid, uuid, uuid, uuid, bigint, text, text)', 'EXECUTE') as signed_in_runs_create,
          has_function_privilege('anon', 'public.create_repayment(uuid, uuid, uuid, uuid, bigint, text, text)', 'EXECUTE') as signed_out_runs_create,
          has_function_privilege('authenticated', 'public.repayment_capacity(uuid, uuid, uuid)', 'EXECUTE') as signed_in_runs_capacity_helper,
          has_function_privilege('authenticated', 'public.member_net_minor(uuid, uuid)', 'EXECUTE') as signed_in_runs_net_helper;
   ```

   g. Nobody can write to the tables directly (expect `false` in every column):

   ```sql
   select has_table_privilege('authenticated', 'public.repayments', 'INSERT') as can_insert,
          has_table_privilege('authenticated', 'public.repayments', 'UPDATE') as can_update,
          has_table_privilege('authenticated', 'public.repayments', 'DELETE') as can_delete,
          has_table_privilege('anon', 'public.repayments', 'SELECT') as signed_out_can_read;
   ```

4. Confirm that the existing app still works: open a trip's Balances tab; the balances and the suggested payments look exactly as before when no repayment exists. The repayment screens (Checkpoint 4) now use these functions.
5. **A real two-session race check is NOT run by the project's automated tests** (the local test engine has a single session). It can only be checked on the live project, and the screens (Checkpoint 4) now exist; it is planned for Checkpoint 6, together with the live end-to-end repayment check.

If something fails, do not edit the migration: tell me which query gave a different result and I will fix it with a new forward migration.

## Troubleshooting

| You see | Meaning and fix |
|---|---|
| "Setup needed" screen | The key or URL in `apps/app/.env` is missing or wrong. Fix the file, then stop and restart `npm run app:web`. |
| "A SECRET Supabase key was found" | You pasted the wrong key. Replace it with the publishable key; rotate the secret one if it was ever shared. |
| "We couldn't find your profile" after signing in | Step 4 was not run (or the account was created before it). Run the SQL again; it fills in missing profiles. |
| "Too many emails were requested" | Free-tier email limit. Wait, or see Step 6. |
| Confirmation link opens a broken page | Step 5 not done, or the link was opened on a different address than `http://localhost:8081`. |
| `verify:supabase` says it cannot reach Supabase | Check internet and the URL in `.env`. |
| You edited `.env` but nothing changed | Settings are read when the app starts. Stop it (Ctrl+C) and start it again. |


---

## M8 setup (#14 to #17 APPLIED LIVE by the owner, user-reported 2026-12-07; see the private development notes)
Apply migrations #14, #15, #16 and #17 in that order, one at a time, each wrapped in `begin; … commit;` (the files contain no transaction statements of their own), verifying with the queries in the private development notes before the next. #17 uses Supabase Storage (the `storage` schema must exist; it does on every Supabase project). No new secret, key or environment variable is needed. The app adds two Expo packages (`expo-image-picker`, `expo-image-manipulator`); install with `npm ci` from the committed lock file. Check the current Storage and bandwidth quotas of the free plan before the closed beta.

## M8.1 setup (#18 and #19 APPLIED LIVE by the owner, user-reported 2026-12-07; Google setup still pending)

Order: #14, #15, #16, #17, then #18 (enforcement OFF). Take a backup first (the private development notes, verified against Supabase CLI 3.5.0). Google provider: see the private development notes and plan section 4. Redirect URLs: your web origin followed by `/**`, `http://localhost:8081/**`, and `tripmate://**`.

## Password recovery (Forgot password)

The app uses Supabase's own recovery (`resetPasswordForEmail`, the PKCE code exchange and `updateUser`). There is no custom token system and no database change.

**How it works.** Sign-in has a "Forgot password?" link. The person enters an email and always sees the same neutral confirmation, whether or not the address is registered. Supabase emails a link that returns to `/reset-password` on the website, or to `tripmate://reset-password` on Android, with a one-time code. The app exchanges the code for a recovery session that can only be used to choose a new password; it never opens Home. After the new password is saved, every session of the account is ended and the person signs in again. A recovery session that is left unfinished is kept as a recovery session after a restart and is ended after one hour.

**Dashboard settings (one-time).** Authentication > URL Configuration > Redirect URLs > Add URL. Add exactly:

| Platform | Redirect URL |
|---|---|
| Website, local development | `http://localhost:8081/reset-password` |
| Website, production (when deployed) | `https://<your web origin>/reset-password` |
| Android development build and release app | `tripmate://reset-password` |

No wildcards. The sign-in redirect URLs you already added (`.../auth-callback`, `tripmate://auth-callback`) are separate and stay as they are. Keep "Confirm email" ON (Authentication > Sign In / Providers > Email). The default **Reset Password** email template (Authentication > Emails > Templates, which shows `{{ .ConfirmationURL }}`) works unchanged with PKCE; do not replace it with a token-hash link. Menu names have moved between dashboard versions; use the dashboard search if you do not see them.

**Same device and browser.** With PKCE the link only works in the browser (or on the phone) where it was requested, because the matching one-time verifier is stored there. A link opened somewhere else cannot be used, and the screen says so and offers a new link. The forgot-password confirmation tells the person to open the link on the same device.

**Email delivery (must be addressed before public deployment).** Supabase's [production checklist](https://supabase.com/docs/guides/deployment/going-into-prod) lists the built-in email service at 2 emails per hour, and its [SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp) describes it as best-effort for trying out Auth, not for production. Some third-party guides also say it only delivers to project team members; that is not stated in the pages above, so treat it as unverified. For real users, configure a custom SMTP provider (Authentication > Emails > SMTP Settings) and raise the hourly limit under Authentication > Rate Limits (custom SMTP starts at 30 per hour). The app also waits 60 seconds before "Send again". Until then, test with an address that belongs to your own team.

## Destination places (migration #20)

Migration `20261209100000_trip_destination_place.sql` lets a trip remember the place chosen from the destination suggestions. It adds three nullable columns to `public.trips` (`destination_address`, `destination_lat`, `destination_lng`) with checks (latitude -90..90, longitude -180..180, address up to 300 characters, and both coordinates set or both empty), and replaces `create_trip` and `update_trip` with versions that take the optional place values. Every guard (sign-in, administrator only, archived, version check, locking) is unchanged, and the grants are the same (signed-in users may execute; anonymous and PUBLIC may not). Trips without a place keep working exactly as before.

It is applied manually by the owner, like the earlier ones: paste the file into the Supabase SQL editor wrapped in `begin;` ... `commit;` (the file has no transaction statements of its own), then compute the file's SHA-256 (`sha256sum supabase/migrations/20261209100000_trip_destination_place.sql`) and record it next to the earlier migrations' hashes. Until it is applied, creating a trip WITHOUT a chosen suggestion keeps working only if the old functions are still present; apply it before releasing the app build that sends place data.

Suggestions come from the free Open-Meteo geocoding API (geocoding-api.open-meteo.com, GeoNames data; cities, towns and regions, not street addresses; the earlier Photon demo server stopped answering). No key or account is needed. It is a shared public service with a fair-use policy: the app only searches after 3 characters, waits 350 ms after typing stops, cancels the previous request and caches results for the session. For heavy production use, self-host Photon or use a paid geocoder (only `apps/app/src/features/places/placesApi.ts` needs to change).

Privacy: only the text the person typed in the destination field is sent to the geocoder. No account, trip, member or device data is sent. If the service is down the field is still a plain text field. The stored coordinates are kept for a future map or weather feature; nothing displays them yet.
