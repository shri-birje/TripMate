# TripMate

TripMate is a travel planning and expense management app for Indian travellers. A trip gets a daily itinerary, packing lists, travel tasks and group polls, and the group records who paid for what, how each expense is split, and who still owes whom, then settles up outside the app (UPI or cash) and records the repayment so the balances stay honest. **TripMate never holds, moves or processes money.**

One TypeScript codebase serves the website, Android and iOS (Expo / React Native Web), backed by Supabase (Postgres, Auth, Storage) with the business rules enforced in the database.

<p>
  <img src="docs/screenshots/home-search-light-390.png" width="19%" alt="Home with the search expanded">
  <img src="docs/screenshots/trip-cover-light-390.png" width="19%" alt="Trip Details with a custom cover photo">
  <img src="docs/screenshots/trip-members-light-390.png" width="19%" alt="Trip Details: Members tab">
  <img src="docs/screenshots/trip-about-light-390.png" width="19%" alt="Trip Details: About tab with cover photo controls">
  <img src="docs/screenshots/plan-hub-light-390.png" width="19%" alt="Trip Details: Plan tab">
</p>

<p>
  <img src="docs/screenshots/home-light-390.png" width="19%" alt="Trips home screen">
  <img src="docs/screenshots/expenses-light-390.png" width="19%" alt="Expenses grouped by day">
  <img src="docs/screenshots/balances-light-390.png" width="19%" alt="Who owes whom">
  <img src="docs/screenshots/repayments-light-390.png" width="19%" alt="Repayments">
  <img src="docs/screenshots/trip-insights-light-390.png" width="19%" alt="Trip insights">
</p>

<p>
  <img src="docs/screenshots/itinerary-light-390.png" width="19%" alt="Daily itinerary">
  <img src="docs/screenshots/packing-light-390.png" width="19%" alt="Personal packing list">
  <img src="docs/screenshots/tasks-light-390.png" width="19%" alt="Travel tasks">
  <img src="docs/screenshots/polls-light-390.png" width="19%" alt="Group polls">
  <img src="docs/screenshots/trip-overview-light-390.png" width="19%" alt="Trip Details: Overview tab">
</p>

<p>
  <img src="docs/screenshots/home-dark-390.png" width="19%" alt="Home, dark appearance">
  <img src="docs/screenshots/trip-overview-dark-390.png" width="19%" alt="Trip Details, dark appearance">
  <img src="docs/screenshots/balances-dark-390.png" width="19%" alt="Balances, dark appearance">
  <img src="docs/screenshots/itinerary-dark-390.png" width="19%" alt="Itinerary, dark appearance">
  <img src="docs/screenshots/plan-hub-dark-390.png" width="19%" alt="Plan tab, dark appearance">
</p>

All screenshots are taken from the running app with synthetic data (the sample cover photo is one of the credited scenery photographs). Scenery photographs are from Wikimedia Commons ([credits](docs/PHOTO_CREDITS.md)). Destination suggestions use the Open-Meteo geocoding API (GeoNames data; cities, towns and regions).

## Status

Local development is complete through milestone 8 and the database migrations #1 to #26 are applied to the author's Supabase project; #27 (trip cover photos), #28 (fixed seven-day invitation links) and #29 (per-account rate limits and photo-upload quotas) are prepared and not yet applied (see docs/M27_M30_MIGRATION_RUNBOOK.md). **Not yet done:** public deployment, app-store release, verified Google sign-in on a real device, and a fully verified restore from backup (a restore test of the production database ran, but its final verification step is unresolved). See [Known limitations](#known-limitations).

## Features

- **Trips and members:** create trips with dates, place and currency; every trip has Overview, Members, Plan and About tabs. Administrators can add their own cover photo (move, zoom and crop it before saving; stored privately, visible only to trip members); otherwise TripMate shows a stable scenic cover. Invite by a link that is valid for 7 days, or by claiming a named placeholder participant; join requests are approved by an administrator.
- **Planning:** a daily itinerary, personal and shared packing lists, travel tasks and group polls for each trip, plus optional destination search-as-you-type (the typed text is sent to the [Open-Meteo geocoding API](https://open-meteo.com/en/docs/geocoding-api), which uses GeoNames data; manual entry always works).
- **Expenses:** shared or private expenses with one or several payers; equal, exact, percentage or share-based splits; categories; edit history; delete and restore.
- **Balances and repayments:** who owes whom, suggested payments, and a repayment flow (record, confirm or reject by the receiver, cancel while pending).
- **Budgets and insights:** trip, category and personal budgets; trip and account-wide spending insights.
- **Accounts:** email sign-up and sign-in, Continue with Google, password recovery by email, light/dark appearance, profile photo (adjusted in a round frame before saving), default currency, privacy and data pages. On the phone, Settings is in the Home three-dot menu; on the website it is on the Profile page.
- **Staying current:** open screens re-read their data from the server about every 30 seconds and when the app returns to the foreground, so another member's repayment or expense appears without reopening the screen; on the phone, pull down to refresh. Supabase Realtime was evaluated and deliberately not used (see ADR-088); changes can take up to about 30 seconds to show.
- **Repayments:** a pending repayment always says who has to act next, why you cannot, and (for administrators) the valid ways forward; on a trip you alone manage you can record repayments on behalf of your guests, clearly labelled as organizer-recorded.
- **Responsive:** phone and desktop layouts from the same screens.

## Technology

| Area | Choice |
|---|---|
| App | Expo SDK 58, React Native 0.88, React 19, Expo Router, React Native Web |
| Language | TypeScript across app, shared package, API and tests |
| Backend | Supabase: Postgres with row-level security, Auth, Storage |
| Business logic | `packages/core` (pure TypeScript, shared by app and tests) and SQL functions in `supabase/migrations` |
| API | Hono (`apps/api`), currently a health endpoint only |
| Tests | Vitest, PGlite (real Postgres engine in-process), Playwright (Edge) |

Design rationale: [docs/TECH_STACK_DECISIONS.md](docs/TECH_STACK_DECISIONS.md) and [docs/ARCHITECTURE_DECISIONS_LOG.md](docs/ARCHITECTURE_DECISIONS_LOG.md).

## Architecture in brief

```
apps/app        Expo app (iOS, Android, web)
apps/api        Hono API (health only for now)
packages/core   Shared rules: money, splits, balances, insights, currency
supabase/       SQL migrations (numbered, applied in order) and database tests
scripts/        Browser check, live verification scripts
docs/           Architecture, database, security, business rules
```

The app talks to Supabase directly. Tables are not writable by signed-in users; every change goes through `SECURITY DEFINER` SQL functions that check the caller, lock the trip, validate the data and write the history. See [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md), [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) and [docs/ARCHITECTURE_DIAGRAMS.md](docs/ARCHITECTURE_DIAGRAMS.md).

## Financial calculation approach

- Money is stored as **integer minor units** (paise) and never as floating point.
- Equal splits distribute the remainder deterministically (the leftover paise go to the lowest member ids), so shares always add up exactly to the expense amount.
- A member's balance is paid minus share, adjusted by **confirmed** repayments that have not been reversed. Pending, rejected and cancelled repayments never count. Private expenses are excluded from shared balances.
- A database invariant keeps every trip's balances summing to zero, and former members must hold a zero balance when an expense changes.
- The same arithmetic exists in `packages/core` and in SQL, and both are tested against shared vectors. Details: [docs/BUSINESS_LOGIC.md](docs/BUSINESS_LOGIC.md), [docs/M7_REPAYMENTS_DESIGN.md](docs/M7_REPAYMENTS_DESIGN.md).

## Security and privacy

- Row-level security on every application table; the anonymous role can read legal documents and preview an invite, nothing else.
- Only the Supabase **publishable** key is used in the app; it refuses to start if it finds a secret key. Real `.env` files are git-ignored.
- Invitation tokens are stored hashed; function search paths are pinned; privilege sets are asserted by tests.
- Profile photos live in a private bucket with size and type limits.
- Destination search sends only the text typed in the search box to the Open-Meteo geocoding API (geocoding-api.open-meteo.com); nothing else and nothing is stored from it.
- Privacy and compliance notes (India's DPDP Act, children, store requirements): [docs/SECURITY_ARCHITECTURE.md](docs/SECURITY_ARCHITECTURE.md), [docs/DPDP_AND_STORE_REQUIREMENTS.md](docs/DPDP_AND_STORE_REQUIREMENTS.md), [docs/CHILDREN_AND_FAMILY_PRIVACY.md](docs/CHILDREN_AND_FAMILY_PRIVACY.md). Account deletion is designed ([docs/ACCOUNT_DELETION_ARCHITECTURE.md](docs/ACCOUNT_DELETION_ARCHITECTURE.md)) but not implemented.

## Testing

| Command | Covers |
|---|---|
| `npm test` | Unit and database tests across all workspaces |
| `npm run typecheck` | Type-check every package |
| `npm run ui:check` | Real-browser flows against a simulated Supabase (no real accounts or email) |
| `npm run verify:supabase` | Checks a configured Supabase project is reachable and locked down (never prints keys) |

The database tests run the actual migrations on PGlite, including concurrency, permission and financial-invariant cases. Live scripts in `scripts/live-*.ts` exercise a real project with disposable accounts.

## Local setup

Requirements: Node.js 20 or newer, npm, and a free Supabase project for accounts.

```powershell
npm install
npm run app:web        # website at http://localhost:8081
npm run api:dev        # optional: API at http://localhost:8787/v1/health
```

Create `apps/app/.env` from `apps/app/.env.example` and follow [docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md) (migrations, dashboard settings). Without a key the app shows a clear "Setup needed" screen. Variables starting with `EXPO_PUBLIC_` are visible to anyone, so they may hold public values only.

Optional: [Google sign-in](docs/GOOGLE_AUTH_SETUP.md), [password recovery](docs/SUPABASE_SETUP.md#password-recovery-forgot-password) and the [Android development build](docs/ANDROID_DEV_BUILD.md). Deployment plan: [docs/DEPLOYMENT_ARCHITECTURE.md](docs/DEPLOYMENT_ARCHITECTURE.md).

## Known limitations

- Not deployed; no store listing. Google sign-in and the Android build are prepared but not yet verified on a physical device.
- Disaster recovery is not fully verified: the restore completed, but its final verification run is unresolved.
- Trip currency is chosen at creation and cannot be changed; the database accepts any three-letter code, so the list of supported currencies is enforced in the app only.
- Maps, bookings, notifications, offline mode, settlement via payment gateways and account deletion are not implemented.
- Repayment corrections exist in the database but are not offered in the normal interface.
- The API app is a placeholder; the mobile and web clients use Supabase directly.

## Attribution

Photographs: [docs/PHOTO_CREDITS.md](docs/PHOTO_CREDITS.md). Design tokens and typography: [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md).
