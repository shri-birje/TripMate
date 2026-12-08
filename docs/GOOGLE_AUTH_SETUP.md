# Google sign-in: setup and test guide

Companion to the private development notes. No secrets belong in this file or in the repo. Nothing below has been run or passed yet.

## How the app does it (read from code)
- Browser-based OAuth through Supabase (`apps/app/src/features/auth/googleAuth.ts`). No native Google SDK, so **no Android client, no SHA-1, no `google-services.json` is needed**. One Google **Web application** client is enough.
- PKCE is on (`src/lib/supabase.ts`, `flowType: 'pkce'`).
- Web: `signInWithOAuth` redirects the page; the client reads `?code=` (`detectSessionInUrl` is true on web) and exchanges it.
- Phone: `signInWithOAuth({skipBrowserRedirect:true})`, then `expo-web-browser` `openAuthSessionAsync`, then `exchangeCodeForSession(code)`. Only a returned address that starts with the requested redirect is accepted.
- `redirectTo` = `Linking.createURL('auth-callback')` on all platforms (`AuthProvider.tsx:99`). That gives:
  - web: `<origin>/auth-callback` (for example `http://localhost:8081/auth-callback`)
  - development build / release: `tripmate://auth-callback`
  - Expo Go: `exp://<LAN-IP>:8081/--/auth-callback` (changes with the network; not supported for this flow, use a development build)
- Sessions: phone = SecureStore (Keystore), web = localStorage (`src/lib/sessionStorage.ts`).
- After any sign-in the legal-acceptance gate runs (`LegalGuard` in `_layout.tsx`). Server enforcement is OFF (`legal_config.enforce=false`).

## A. Google Cloud Console (needs your Google login)
1. https://console.cloud.google.com : create or pick a project, for example `TripMate`. Expected: project name shows in the top bar.
2. Google Auth Platform (older UI: APIs & Services > OAuth consent screen) > Get started / Branding: app name `TripMate`, user support email `<YOUR_SUPPORT_EMAIL>`, developer contact email. Audience: **External**. Expected: consent screen status "Testing".
3. Audience > Test users > Add users: your own Google accounts that will test (only these can sign in while in Testing). Expected: they are listed.
4. Data Access (Scopes): only `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Add nothing else.
5. Clients (older UI: Credentials) > Create client > Application type **Web application**, name `TripMate Supabase`.
   - Authorised redirect URIs: `https://<PROJECT_REF>.supabase.co/auth/v1/callback`. Copy the exact value from Supabase (section B step 1). This is the only URI Google ever calls.
   - Authorised JavaScript origins: **not needed** (Google redirects to Supabase's server; the page never calls Google's JS). Leave empty.
6. Create. Copy the Client ID and Client secret into a password manager only. Do not paste them in chat, a file in the repo, or a screenshot.

## B. Supabase dashboard (needs your login)
1. Authentication > Sign In / Providers > Google: copy the displayed **Callback URL** (use it in A5). Enable, paste Client ID and Client secret (secret goes only here). Leave "Skip nonce check" OFF. Save. Expected: provider shows Enabled.
2. Authentication > URL Configuration:
   - Site URL: `https://<PRODUCTION_WEB_ORIGIN>` (use `http://localhost:8081` until a site exists).
   - Redirect URLs (exact, no wildcards):
     - `http://localhost:8081/auth-callback` (default `expo start --web` port)
     - `http://localhost:8099/auth-callback` (only if you run `scripts/ui-check.ts`, default port 8099, `UI_CHECK_PORT`)
     - `https://<PRODUCTION_WEB_ORIGIN>/auth-callback` (when deployed)
     - `tripmate://auth-callback` (development build and release app)
     - LAN dev (phone browser to PC) uses `http://<LAN-IP>:8081/auth-callback`; add only when you actually test that, remove afterwards.
     - Expo Go `exp://...` : do not add. Expo Go cannot test OAuth (its address changes and the `tripmate` scheme is not registered there). A development build registers `tripmate://` stably.
   - Why exact: the code only ever sends the `/auth-callback` path, so a wildcard adds risk and no benefit. If a value is missing, Supabase falls back to the Site URL and the phone never returns to the app.
3. Authentication > Sign In / Providers > Email: keep **Confirm email ON**. This matters for linking (section D b).
4. Authentication: leave "Allow manual linking" OFF.

## C. Test steps
### Local web
1. `cd apps/app` and `npx expo start --web --port 8081`. Open http://localhost:8081, go to Sign in, press Continue with Google.
2. Expected: Google account picker (a test user), consent, then back at `/auth-callback`, brief loading, then Home (or the legal-acceptance screen first for a new account).
3. Failure causes (read the address bar / error page):
   - Google page `Error 400: redirect_uri_mismatch`: the URI in A5 differs from the Supabase callback URL. Copy it again, no trailing slash.
   - Google `Error 403: access_denied` / "app not verified": the account is not in Test users.
   - Back on the app with `error=...` or Supabase JSON `requested path is invalid`: the redirect is not in B2. Add the exact URL.
   - Returns to Site URL instead of `/auth-callback`: same cause.

### Android (development build, phone)
1. Needs a development build (not Expo Go) that includes `expo-web-browser` and `tripmate://`; installed on the phone. Another workstream owns the build config.
2. Open the app > Sign in > Continue with Google. Expected: a Chrome Custom Tab opens Google; pick a test account; the tab closes and the app shows Home (or the legal screen).
3. Closing the tab or tapping back: the app stays on Sign in with no error (treated as cancelled). Denying consent: also cancelled.
4. "Google sign-in did not finish": the return address did not match `tripmate://auth-callback` (check B2) or the code exchange failed (clock, or the app was killed during the trip because the PKCE verifier is kept in app storage; retry).
5. "not available in this version": the build lacks `expo-web-browser`; rebuild.
6. Supabase side: Dashboard > Logs > Auth logs shows the failing request with the reason.

### What to send back (nothing secret)
Pass/fail per row below, the text of any error message, and the Auth log line text. Never the client secret, tokens, the OAuth URL with `code=`, or a screenshot of the Google credentials page.

## D. Account-linking test plan (all NOT RUN)
Supabase behaviour to confirm, not assume: it links identities with the same email into one user; the research doc marks the verified-email conditions as UNVERIFIED. Treat these tests as the evidence.

| # | Scenario | Expected | Check in Auth > Users | Result |
|---|---|---|---|---|
| a | Email/password account (confirmed) exists; Google sign-in with the same, Google-verified email | Signs in to the SAME user; no duplicate | One row; Identities lists `email` and `google`; same user id; trips still visible | not run |
| b | Password sign-up, never confirmed (Confirm email ON); then Google with that email | Risk case. Expected safe outcomes: the unconfirmed password identity is not trusted/linked, or is replaced so the old password cannot sign in. Unsafe outcome: the old password works on the Google-linked user | Count rows and identities; then try the OLD password: it must fail or the account must still require confirmation | not run |
| c | Google account whose email is unverified (rare) | Not linked to an existing same-email user; separate user or refused | No `google` identity added to the existing user | not run |
| d | First-time Google user | New user; `profiles` row created by trigger `handle_new_user` (name falls back to email prefix; Google `display_name` metadata is not set so the prefix is used); legal gate appears; enforcement OFF means creating trips still works if skipped server-side but the screen must show | `profiles` has a row for the id; `legal` acceptance row after accepting | not run |
| e | Invite link while signed out, then Continue with Google | Invite is remembered (`pendingInvite`, 1 h), Google round trip, return and land on `/join/<token>`, then join/request works | Membership or join request row for the new user | not run |

Unit-level coverage: `googleAuth.test.ts` (callback parsing, cancel, hostile redirect, exchange errors) and `callbackDestination.test.ts` (invite resume, no open redirect). Linking itself happens on Supabase servers and cannot be unit tested.

## E. Security checklist
- [ ] App env has only the publishable key (`supabaseConfig` rejects secret keys); no service-role key anywhere in apps.
- [ ] Google client secret exists only in the Supabase dashboard and your password manager.
- [ ] Redirect allowlist is exact (section B2); no `**` entries; localhost entries removed from production project.
- [ ] PKCE on (`flowType: 'pkce'`); Skip nonce check OFF.
- [ ] Confirm email ON; manual linking OFF.
- [ ] Consent screen scopes are only openid/email/profile.
- [ ] Screenshots and logs never show the secret, `code=` values, or tokens.
- [ ] Rotation: if the secret leaks, Google Console > Clients > your client > add a new secret, paste it into Supabase, then disable the old one.
