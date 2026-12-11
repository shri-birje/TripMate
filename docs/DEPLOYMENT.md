# Deployment

TripMate needs **static hosting for the web app** and the existing **Supabase project**. The Hono API (`apps/api`) only serves a health endpoint and is not used by the product, so it is not deployed.

## Web app (recommended: Cloudflare Pages, free plan)
Any static host that supports custom response headers and a single-page fallback works (Cloudflare Pages, Netlify, Vercel). GitHub Pages cannot set security headers.

1. Build: `cd apps/app && npx expo export --platform web` (output in `apps/app/dist`; `web.output` is `single`, so the host must serve `index.html` for unknown paths).
2. Build-time environment (public values only): `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `EXPO_PUBLIC_SITE_URL` = the deployed origin. `EXPO_PUBLIC_API_BASE_URL` is not needed.
3. Publish `dist` with a SPA fallback and headers (the repository ships `apps/app/public/_headers` and `_redirects`, copied into `dist` by the export):
   `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation off), `X-Frame-Options: DENY`.
   A **Content-Security-Policy** is not included yet: introduce it in report-only mode first (it must allow the app's own origin, the Supabase project URL for API, Auth and Storage, `geocoding-api.open-meteo.com`, Google sign-in, and `data:`/`blob:` images) and enforce it once clean.
4. Do **not** publish source maps.

## Supabase
* Apply the migrations ([MIGRATIONS.md](MIGRATIONS.md)).
* Authentication → URL Configuration: set the Site URL to the deployed origin and add exactly `https://<origin>/auth-callback` and `https://<origin>/reset-password` (plus `tripmate://auth-callback` and `tripmate://reset-password` for Android). No wildcards.
* Configure custom SMTP and review Authentication → Rate Limits (the built-in sender allows only a few emails per hour); keep **Confirm email** on; consider CAPTCHA if automated sign-ups appear.
* Google sign-in: [GOOGLE_AUTH_SETUP.md](GOOGLE_AUTH_SETUP.md): add the production origin to the OAuth client and Supabase redirect list.
* Storage: the `avatars` and `trip-covers` buckets must show **Private**.
* The free tier has no point-in-time recovery; take your own backups before real users.

## Android
Development builds: [ANDROID_DEV_BUILD.md](ANDROID_DEV_BUILD.md). A signed release APK: [ANDROID_RELEASE_APK.md](ANDROID_RELEASE_APK.md). iPhone users use the website.

## Before announcing it
Work through [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md): open launch items are server-side image validation, a Content-Security-Policy, an edge rate limit for the signed-out invitation preview, CAPTCHA (if needed), a verified restore routine, and physical-device and real concurrent-session verification.
