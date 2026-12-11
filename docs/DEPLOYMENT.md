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

What the build ships (verified with a production export and a browser check under the policy): every deep link (`/join/<token>`, `/reset-password`, `/confirm-email`, `/auth-callback`) is answered by `404.html`, a copy of `index.html` made by `scripts/spa-fallback.mjs`. There is deliberately no `/* /index.html 200` rule: Cloudflare reports that rule as a redirect loop and ignores it, fingerprinted assets cached for a year, and the response headers in `apps/app/public/_headers`: HSTS, `nosniff`, referrer policy, permissions policy, `X-Frame-Options: DENY`, and a **Content-Security-Policy** that allows only the site itself, `*.supabase.co` (API, Auth, Storage, Realtime sockets) and `geocoding-api.open-meteo.com`, with the one inline theme script allowed by hash (a test fails if the script and the hash drift apart). No source maps are produced. Use the free `*.pages.dev` address first; a custom domain can be added later without code changes (add it to the Supabase redirect list).

## Supabase dashboard (production configuration)

1. **Authentication → URL Configuration:** Site URL = `https://tripmate-7sw.pages.dev` (the address the email links use). Redirect URLs, exactly these and no wildcards: `https://tripmate-7sw.pages.dev/auth-callback`, `https://tripmate-7sw.pages.dev/reset-password` (the request for a reset still names it), `tripmate://auth-callback`, `tripmate://reset-password`. Remove the `localhost` entries before opening to the public.
1b. **Authentication → Emails → Templates:** paste the five files in `docs/email-templates/` (subjects are listed in that folder's README). Do this only after the version of the app with `/confirm-email` and token-hash `/reset-password` is live. Turn on the password and email change notifications.
2. **Authentication → Sign In / Providers → Email:** *Confirm email* ON, minimum password length 8 (the templates are step 1b).
3. **Google sign-in** ([GOOGLE_AUTH_SETUP.md](GOOGLE_AUTH_SETUP.md)): the Google OAuth client's redirect URI stays Supabase's own `https://<project-ref>.supabase.co/auth/v1/callback`; nothing in Google changes for the new site because the browser flow goes through Supabase. The new site address only has to be in the Supabase redirect list above.
4. **Custom SMTP** (Authentication → Emails → SMTP Settings): the built-in sender allows about 2 emails an hour, which is not enough for real sign-ups. Use any provider with a free tier (for example Brevo, Resend or Gmail SMTP with an app password); use a sender address you control; then Authentication → Rate Limits: raise *emails per hour* to what the provider allows (for example 30) and leave the sign-in, sign-up and token limits at their defaults.
5. **Storage:** buckets `avatars` and `trip-covers` must show **Private** (Storage → Policies shows the TripMate policies from migrations #17, #27, #29, #30; add nothing public).
6. **Abuse protection:** Authentication → Attack Protection → enable CAPTCHA (Cloudflare Turnstile, free) **only if** automated sign-ups appear; it needs the matching widget in the sign-up screen, which is not built yet.
7. **Server-side image validation** (recommended before inviting the public): deploy the Edge Function in `supabase/functions/validate-upload` and attach it to uploads:
   1. Edge Functions → *Deploy a new function* → name `validate-upload` → add the two files `index.ts` and `jpegCheck.ts` from that folder (or run `supabase functions deploy validate-upload --no-verify-jwt` from a machine with the CLI logged in).
   2. Edge Functions → Secrets → add `UPLOAD_WEBHOOK_SECRET` = a long random string (generate one; keep it out of Git).
   3. Database → Webhooks → *Create*: table `storage.objects`, event **Insert**, type *Supabase Edge Functions* → `validate-upload`, add the HTTP header `x-webhook-secret` with the same value.
   4. Test with your own account: set a profile photo and a trip cover (both must still work); an invalid file is deleted within seconds and its pointer cleared.
   It checks every new file's real bytes (complete JPEG, sane dimensions, no GPS location data) and deletes anything else. It runs inside the free Edge Functions allowance.

## After the first deploy
Open the site, sign up with a real email, confirm the link, sign in, create a trip, add an expense, set a profile photo, sign out, request a password reset and use the email link, and open an invitation link in a private window. Then put the working address in the README.

## Android
Development builds: [ANDROID_DEV_BUILD.md](ANDROID_DEV_BUILD.md). A signed release APK: [ANDROID_RELEASE_APK.md](ANDROID_RELEASE_APK.md). iPhone users use the website.

## What is and is not a launch blocker
Before the site is public: steps 1–5 above (including real email delivery) and a successful run of "After the first deploy". Strongly recommended the same week: step 7. Accepted risks for an early-access launch, with the reason in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md): the signed-out invitation preview has no per-visitor limit (the database cannot key on an anonymous visitor and the Supabase host cannot sit behind Cloudflare; guessing a 256-bit token is infeasible, so the risk is load only); no CAPTCHA until abuse is seen; the 3 build-tooling audit findings behind Expo; a verified backup and restore routine; real concurrent-session and physical-device verification.
