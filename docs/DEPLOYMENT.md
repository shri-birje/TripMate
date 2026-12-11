# Deployment

TripMate needs **static hosting for the web app** and the existing **Supabase project**. The Hono API (`apps/api`) is a health endpoint only; the app never calls it (`apps/app/src/lib/api.ts` is not imported by any screen), so it is **not deployed**.

## Web app: Cloudflare Pages (Free plan)

Create the project from the GitHub repository (Workers & Pages → Create → Pages → Connect to Git → `shri-birje/TripMate`) with:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | None |
| Root directory | *(leave empty: the repository root)* |
| Build command | `npm ci && npm run build:web` |
| Build output directory | `apps/app/dist` |
| Node.js | 22 (pinned by `.node-version`) |

**Environment variables** (Production; Settings → Variables). All three are public values, compiled into the site:

| Name | Value |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | the Project URL from Supabase (Project Settings → API) |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | the **publishable** key (`sb_publishable_…`). **Never** the secret or `service_role` key: the app refuses to start with one |
| `EXPO_PUBLIC_SITE_URL` | the site's own address, e.g. `https://tripmate.pages.dev` (set after the project exists, then redeploy) |

What the build ships (verified with a production export and a browser check under the policy): no redirect rule and no top-level 404.html, so Cloudflare's built-in single-page fallback serves index.html with HTTP 200 for every valid route (/join/<token>, /reset-password, /confirm-email, /auth-callback). A top-level 404.html would disable that fallback and turn every deep link into a 404. Fingerprinted assets are cached for a year, and the response headers are in apps/app/public/_headers.

## Supabase dashboard (production configuration)

1. **Authentication → URL Configuration:** Site URL = `https://tripmate-7sw.pages.dev` (the address the email links use). Redirect URLs, exactly these and no wildcards: `https://tripmate-7sw.pages.dev/auth-callback`, `https://tripmate-7sw.pages.dev/reset-password` (the request for a reset still names it), `tripmate://auth-callback`, `tripmate://reset-password`. Remove the `localhost` entries before opening to the public.
1b. **Authentication → Emails → Templates:** paste the five files in `docs/email-templates/` (subjects are listed in that folder's README). Do this only after the version of the app with `/confirm-email` and token-hash `/reset-password` is live. Turn on the password and email change notifications.
2. **Authentication → Sign In / Providers → Email:** *Confirm email* ON, minimum password length 8 (the templates are step 1b).
3. **Google sign-in** ([GOOGLE_AUTH_SETUP.md](GOOGLE_AUTH_SETUP.md)): the Google OAuth client's redirect URI stays Supabase's own `https://<project-ref>.supabase.co/auth/v1/callback`; nothing in Google changes for the new site because the browser flow goes through Supabase. The new site address only has to be in the Supabase redirect list above.
4. **Custom SMTP** (Authentication → Emails → SMTP Settings): the built-in sender allows about 2 emails an hour, which is not enough for real sign-ups. Use any provider with a free tier (for example Brevo, Resend or Gmail SMTP with an app password); use a sender address you control; then Authentication → Rate Limits: raise *emails per hour* to what the provider allows (for example 30) and leave the sign-in, sign-up and token limits at their defaults.
5. **Storage:** buckets `avatars` and `trip-covers` must show **Private** (Storage → Policies shows the TripMate policies from migrations #17, #27, #29, #30; add nothing public).
6. **Abuse protection:** Authentication → Attack Protection → enable CAPTCHA (Cloudflare Turnstile, free) **only if** automated sign-ups appear; it needs the matching widget in the sign-up screen, which is not built yet.
7. **Server-side image validation (optional, but do it before inviting the public).** Files: `supabase/functions/validate-upload/` (`index.ts`, `handler.ts`, `jpegCheck.ts`).
   1. **Deploy the function.** Dashboard: Edge Functions → *Deploy a new function* → name `validate-upload` → add `index.ts`, `handler.ts` and `jpegCheck.ts` as three files (keep the names). Or with the Supabase CLI from the repository root: `supabase functions deploy validate-upload --no-verify-jwt`.
   2. **Turn OFF JWT verification** for this function (Edge Functions → `validate-upload` → *Enforce JWT verification* = off, or the `--no-verify-jwt` flag). The webhook sends no user token; the function authenticates the webhook with its own secret, which is checked first.
   3. **Set the secret.** Edge Functions → Secrets → `UPLOAD_WEBHOOK_SECRET` = a random string of at least 32 characters. Create it with a password manager (never paste it into chat, Git or a screenshot). Use the same value in step 4.
   4. **Add the database webhook.** Database → Webhooks → *Create a new hook*: name `validate-upload-insert`; table **`storage.objects`** (choose the schema `storage`; if it is not listed, stop and tell me, do not use another table); events **Insert** only; type *Supabase Edge Functions* → `validate-upload`; HTTP headers: add `x-webhook-secret` = the secret from step 3.
   5. **Start in observe mode.** Secrets → add `VALIDATE_UPLOAD_MODE` = `observe`. In observe mode nothing is removed; would-be rejections are only logged (Edge Functions → `validate-upload` → Logs, event `upload_would_reject`). Redeploy if the dashboard asks.
   6. **Check real uploads.** On the site, set a profile photo and a trip cover (both must still work). In the logs there must be **no** `upload_would_reject` entries for these. If there are, do not switch to enforce: send me the reason and the log line.
   7. **Switch to enforce** when step 6 is clean: change `VALIDATE_UPLOAD_MODE` to `enforce` (or delete the secret). Then re-run step 6.
   **Expected responses** (checked with a manual request, e.g. from PowerShell with `Invoke-WebRequest`, using the function's URL from its page): a request without the secret → **401**; with the wrong secret → **401**; `GET` → **405**; a body that is not JSON → **400**; a valid secret and a path outside the app's pattern → **400**; a valid secret with a valid file → **200** `{"result":"ok"}`; an invalid file → **200** `{"result":"rejected"}` (or `"observed"` in observe mode); a cleanup failure → **500** (the webhook retries; nothing is reported as rejected).
   **Retries and their limits.** Temporary failures (timeouts, 5xx, 429) from Storage or the database are retried inside the function up to 3 times, with short backoff, and never for longer than about 2.5 seconds in total, so the answer returns within the webhook timeout. Missing files, refusals and bad requests are not retried. Every step is safe to repeat. A failure that persists is logged as `upload_check_failed` with `persistent: true` (no secret, no file name, no user id) and answered 500. **Important:** these retries only help if the webhook event reaches the function. If the event never arrives (the function was down, or Supabase did not deliver it), nothing inside the function can recover that file. Check for leftovers in Storage after a known outage, and remove any file that was not checked (the file list is in the dashboard, Storage → `avatars` / `trip-covers`).

   **Redeploy the updated function** (no webhook, secret or observe-mode change is needed): Edge Functions → `validate-upload` → edit `index.ts`, `handler.ts` and `jpegCheck.ts` with the new contents → *Deploy*. Or with the CLI from the repository root: `supabase functions deploy validate-upload --no-verify-jwt`. Keep JWT verification off and the mode at `observe`. Then upload a profile photo and a trip cover once and check the function logs show no `upload_check_failed` or `upload_would_reject` entries.

   **What this is, and is not.** It checks each new file after it is stored, within seconds; an invalid file is removed and its pointer cleared. It is **not** a block before Storage accepts the file: for a short moment the file exists and could be fetched by someone who already has its exact link. Only a person who may see that trip or profile can request it, and the window is short. Storage's own limits (size and type) apply before the upload is accepted; the JPEG structure, dimensions and GPS checks happen after. The check does not re-encode pictures and does not strip other metadata such as device details; legitimate uploads from the app are already re-encoded on the phone. Details and remaining gaps: `docs/PHOTO_STORAGE_SECURITY.md`.

## After the first deploy
Open the site, sign up with a real email, confirm the link, sign in, create a trip, add an expense, set a profile photo, sign out, request a password reset and use the email link, and open an invitation link in a private window. Then put the working address in the README.

## Android
Development builds: [ANDROID_DEV_BUILD.md](ANDROID_DEV_BUILD.md). A signed release APK: [ANDROID_RELEASE_APK.md](ANDROID_RELEASE_APK.md). iPhone users use the website.

## What is and is not a launch blocker
Before the site is public: steps 1–5 above (including real email delivery) and a successful run of "After the first deploy". Strongly recommended the same week: step 7. Accepted risks for an early-access launch, with the reason in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md): the signed-out invitation preview has no per-visitor limit (the database cannot key on an anonymous visitor and the Supabase host cannot sit behind Cloudflare; guessing a 256-bit token is infeasible, so the risk is load only); no CAPTCHA until abuse is seen; the 3 build-tooling audit findings behind Expo; a verified backup and restore routine; real concurrent-session and physical-device verification.
