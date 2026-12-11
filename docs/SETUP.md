# Local setup

Requirements: Node.js 20+, npm, and a free Supabase project.

## 1. Install and run
```bash
npm install
cp apps/app/.env.example apps/app/.env   # then fill in the two Supabase values below
npm run app:web                          # website at http://localhost:8081
npm run api:dev                          # optional: Hono API at http://localhost:8787/v1/health
```
Without a key the app shows a "Setup needed" screen. `npm run verify:supabase` checks that the configured project is reachable and locked down (it never prints keys).

## 2. Keys
| Key | Use |
|---|---|
| **Publishable** (`sb_publishable_…`) | the only key the app uses (`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`); public by design, limited by row-level security |
| **Secret / `service_role`** | **never** in the app, in Git or in screenshots; the app refuses to start if it finds one |

Everything starting with `EXPO_PUBLIC_` is compiled into the bundle and visible to anyone. `apps/api/.env.example` lists the API's own settings.

## 3. Database
Apply the migrations as described in [MIGRATIONS.md](MIGRATIONS.md). They also create the two private Storage buckets (`avatars`, `trip-covers`).

## 4. Supabase dashboard
* **Authentication → URL Configuration:** Site URL = your web origin (`http://localhost:8081` for development). Redirect URLs, exactly (no wildcards): `…/auth-callback` and `…/reset-password` on each web origin, plus `tripmate://auth-callback` and `tripmate://reset-password` for Android.
* **Authentication → Sign In / Providers → Email:** keep **Confirm email** on; minimum password length 8. Keep the default *Reset Password* email template (the app uses PKCE; a recovery link only works in the browser or phone that requested it).
* **Email delivery:** Supabase's built-in sender allows only a few emails per hour. Configure custom SMTP and review Authentication → Rate Limits before real users.
* **Google sign-in (optional):** [GOOGLE_AUTH_SETUP.md](GOOGLE_AUTH_SETUP.md).

## 5. Tests
```bash
npm test                 # unit tests in core, app, api, and the database suite
npm run typecheck
npm run ui:check         # Playwright against a simulated Supabase; set UI_ONLY=<scenario keys> to run a subset
```
The browser suite needs a local Chromium or Edge. Android development builds: [ANDROID_DEV_BUILD.md](ANDROID_DEV_BUILD.md).
