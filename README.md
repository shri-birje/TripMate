# TripMate

TripMate is an app for planning group trips and keeping shared expenses honest. A group plans a trip together (itinerary, packing, tasks, polls), records who paid for what and how each cost is split, sees exactly who owes whom, and records repayments once people have settled up outside the app. **TripMate never holds, moves or processes money.**

**Live website: [tripmate-7sw.pages.dev](https://tripmate-7sw.pages.dev)**. Sign up, plan a trip and try it in any browser.

One TypeScript codebase serves the website, Android and iOS (Expo / React Native Web). Data lives in Supabase (PostgreSQL, Auth, Storage), and the rules that protect money and membership are enforced in the database rather than trusted to the client.

## Product demo

[![TripMate 25-second product demo](docs/media/TripMate-Demo-Thumbnail.jpg)](https://github.com/shri-birje/TripMate/releases/download/v0.1.0/TripMate-Demo.mp4)

[Watch or download the 25-second demo (MP4)](https://github.com/shri-birje/TripMate/releases/download/v0.1.0/TripMate-Demo.mp4). Live website: [tripmate-7sw.pages.dev](https://tripmate-7sw.pages.dev). Android build: [v0.1.0 release](https://github.com/shri-birje/TripMate/releases/tag/v0.1.0).

The demo shows the real app with synthetic data (made-up names and amounts). The music is original and synthesized for the video. Trip cover photographs come from Wikimedia Commons under CC BY / CC BY-SA licences; authors and licences are listed in [docs/PHOTO_CREDITS.md](docs/PHOTO_CREDITS.md).

<p>
  <img src="apps/app/assets/landing/trips-light.jpg" width="24%" alt="Trips home screen">
  <img src="apps/app/assets/landing/trip-light.jpg" width="24%" alt="A trip with its cover photo and tabs">
  <img src="apps/app/assets/landing/plan-light.jpg" width="24%" alt="Trip planning: itinerary, packing, tasks, polls">
  <img src="apps/app/assets/landing/expenses-light.jpg" width="24%" alt="Expenses grouped by day">
</p>
<p>
  <img src="apps/app/assets/landing/balances-light.jpg" width="24%" alt="Who owes whom">
  <img src="apps/app/assets/landing/repayments-light.jpg" width="24%" alt="Repayments awaiting confirmation">
  <img src="apps/app/assets/landing/insights-light.jpg" width="24%" alt="Spending insights">
  <img src="apps/app/assets/landing/trips-dark.jpg" width="24%" alt="Home in the dark appearance">
</p>

All screenshots show the running app with synthetic data. Cover photographs are credited in [docs/PHOTO_CREDITS.md](docs/PHOTO_CREDITS.md).

## Android (portfolio preview)

A signed Android build, [v0.1.0](https://github.com/shri-birje/TripMate/releases/tag/v0.1.0), is a portfolio demonstration build for private testing. It runs standalone against the same live backend as the website; no laptop or development server is needed.

1. Download `TripMate-0.1.0.apk` from the release and compare its SHA-256 with the one in the release notes.
2. Open the file on an Android 7.0+ phone and allow installing from that source when asked.
3. A development build signed with a different key must be uninstalled first (Android refuses to update across signing keys).

Build steps and signing requirements: [docs/ANDROID_RELEASE_APK.md](docs/ANDROID_RELEASE_APK.md).

## What it does

- **Trips and people:** trips with dates, destination and currency; administrators and members; named guests that a real person can later claim; invitation links that are valid for 7 days and **never add anyone by themselves** (an administrator approves each request); optional cover photo (private, cropped on the device).
- **Expenses:** shared or private expenses with one or several payers; equal, exact, percentage or share-based splits; categories; edit history; delete and restore.
- **Balances and repayments:** who owes whom with suggested payments; repayments are recorded, then confirmed or rejected by the receiver, with reversal requests and a two-administrator override for corrections; organisers of a solo-managed trip can record repayments on behalf of their guests.
- **Planning:** daily itinerary, personal and shared packing lists, travel tasks and group polls; destination search that works offline for states, countries and major cities.
- **Budgets and insights:** trip, category and personal budgets; trip and account-wide spending insights (your own spending, or whole trips).
- **Accounts:** email sign-up, Google sign-in, password recovery, light and dark appearance, profile photo, privacy and data pages.
- **Trip lifecycle:** archive and restore, leave a trip (refused while money is owed), and permanent deletion for trips that were never shared ([docs/TRIP_DELETION.md](docs/TRIP_DELETION.md)).
- **Responsive:** phone and desktop layouts from the same screens.

## Engineering highlights

- **Integer money.** Amounts are integer minor units (paise) in TypeScript and SQL, never floating point. Equal splits give the remainder deterministically, and a deferred database trigger verifies that shares add up exactly to each expense.
- **Rules in the database.** Signed-in users cannot write tables. Every change is a `SECURITY DEFINER` function with a pinned `search_path` that authenticates with `auth.uid()`, locks the trip row first, validates, writes history and commits in one transaction. Row-level security covers every read; an audit test holds the set of callable functions to an explicit allow-list.
- **Concurrency.** Every writer takes the same per-trip lock, so joins, invitations, expenses, repayments, plan edits and deletion serialise; edits carry the version the user saw; expenses and repayments are idempotent by client-generated id.
- **Append-only history.** Expense revisions, repayment events and membership events cannot be changed or deleted, even by the table owner.
- **Abuse limits.** Per-account rate limits (HTTP 429) and upload quotas implemented as database triggers and a restrictive Storage policy, because the app talks to Supabase directly.
- **Private media.** Photos live in private buckets and are shown through 15-minute signed links.
- **Tested on real PostgreSQL semantics.** The database suite runs the actual migrations on PGlite; a Playwright suite drives the real app against a simulated backend.

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/BUSINESS_LOGIC.md](docs/BUSINESS_LOGIC.md), [docs/SECURITY.md](docs/SECURITY.md).

## Technology

| Area | Choice |
|---|---|
| App | Expo SDK 58, React Native 0.88, React 19, Expo Router, React Native Web |
| Language | TypeScript across app, shared package, API and tests |
| Backend | Supabase: PostgreSQL with row-level security, Auth, Storage, Vault |
| Shared logic | `packages/core` (pure TypeScript) and SQL functions in `supabase/migrations` |
| API | Hono (`apps/api`), a health endpoint only; the product does not depend on it |
| Tests | Vitest, PGlite, Playwright |

## Repository layout

```
apps/app        Expo Router app (Android, iOS, web)
apps/api        Hono service (health endpoint)
packages/core   Money, splits, balances, repayments, budgets, insights, planning rules
supabase/       Migrations, generated apply packages, database tests
scripts/        Browser regression suite, data builders, Supabase reachability check
docs/           Architecture, security, migrations, setup and deployment
```

## Getting started

Requirements: Node.js 20+, npm, a free Supabase project.

```bash
npm install
cp apps/app/.env.example apps/app/.env     # add your Supabase URL and publishable key
npm run app:web                            # http://localhost:8081
```

Full instructions (keys, dashboard settings, Google sign-in, Android): [docs/SETUP.md](docs/SETUP.md). Database migrations: [docs/MIGRATIONS.md](docs/MIGRATIONS.md). Deployment: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Testing

```bash
npm test               # core, app, api and the database suite
npm run typecheck
npm run ui:check       # Playwright against a simulated Supabase (needs Chromium or Edge)
```

## Limitations

- The website is live and the Android preview build was tested by the author on one physical phone. It is a portfolio demonstration, not a production launch: Terms and Privacy are drafts, and verification against concurrent real database sessions is tracked in [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md).
- Open launch items: a verified backup and restore routine, real concurrent-session verification, and the choices listed in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (server-side image validation setup, CAPTCHA only if abuse appears, no per-visitor limit on the signed-out invitation preview).
- A trip's currency is fixed at creation. Maps, bookings, notifications, offline mode, payment-gateway settlement and account deletion are not implemented.
- Changes made by other members appear within about 30 seconds (polling, not Realtime).

## Attribution

Photographs: [docs/PHOTO_CREDITS.md](docs/PHOTO_CREDITS.md). Place data: GeoNames (CC BY 4.0) with live suggestions from [Open-Meteo](https://open-meteo.com/) ([docs/PLACES_DATA.md](docs/PLACES_DATA.md)). Fonts: Inter and Fraunces (SIL OFL, licences in `apps/app/public/fonts`). Design tokens: [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md).
