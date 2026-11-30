# TripMate roadmap (revised) and consolidated M8 architecture proposal

Status: **M7 close-out in progress (live pagination and races passed; migration #13 evidence and an Android visual re-check outstanding). Decisions D1 to D10 APPROVED by the owner; the detailed design and the remaining decisions D11 to D15 are in `M8_ARCHITECTURE.md`. Nothing in M8 has been built and M8 does not start until M7 is closed.** No dependency was added, no migration was applied, no live schema was touched. Historical milestone records (M0 to M7) are not renumbered. Items that need your approval are collected in section 7 so they can be answered in one pass.

---

## 1. Development method from here

- **Feature batches**, built in dependency order, each with its own architecture note up front, focused tests while building, affected suites after related changes, one broad regression at the batch boundary, and documentation updated in the same change.
- **Approval is requested once per batch**, for consequential decisions only: financial rules, permissions and privacy, database architecture, storage, security, new dependencies. UI details are decided within the approved direction.
- **Test layers are always reported separately:** local unit/database tests, fake-backend browser simulations, live Supabase verification, native-device verification. A layer that was not run is reported as NOT RUN.
- **Git:** logical commits per completed group; dependency and secret checks before any push; no history rewrite, no force-push; the lock-file fix `6aa83b6` is kept; unrelated working-tree changes and generated screenshots are never committed.

## 2. Revised roadmap

Original numbering is kept in the record. The new batches replace the old plan from M8 onward.

| Milestone | Scope | Notes on the old plan |
|---|---|---|
| M0 to M7 | Complete, as recorded (M7 closes when the evidence in `M7_CLOSEOUT.md` is in) | unchanged |
| **M8 — Complete financial management** | Solo trips, personal expenses, budgets, owner-managed guest trips, profile photos, dashboard | Replaces old "M8 dashboard, activity feed, basic budgets". The **activity feed moves to M10.** |
| **M9 — Planning and collaboration** | Day-wise itinerary, places and activities with estimates, accommodation and transport plans, proposals and voting, tasks, packing lists, planned vs actual | new |
| **M10 — Travel organisation** | Bookings, tickets and documents, receipts, activity feed, in-app and push notifications, maps | new (feed moved here) |
| **M11 — Real-world utilities** | Offline reading, offline expense entry with a sync queue, version-conflict handling, multi-currency, CSV and PDF export, reports | new |
| **M12 — Meaningful AI** | Receipt extraction, natural-language expense drafts, itinerary planning, dynamic assistance, context-aware assistant | new |
| **M13 — Production readiness** | Replaces old "M10 hardening and live deployment" | old "M9 web layouts, dark mode, accessibility" was largely delivered by the UI redesign phases; its remaining accessibility audit moves to M13 |

### Recommended early release point (R1)
Do not wait for M13. After **M8**, cut a **closed beta (R1)** for solo travellers and small groups, behind a short **release gate** pulled forward from M13: ADR-054 rate limiting, a decision on consistent-snapshot reads (section 9), account deletion and recovery, privacy/terms/contact pages, a hosted deployment, scheduled backups, and a native-device pass. Everything after R1 ships as normal updates.

### Critical items that must not wait for M13
ADR-054 rate limiting (before any public access); any authorisation defect (fixed immediately, as migration #13 below); dependency reproducibility (done in `6aa83b6`); privacy rules for every new data type (designed in the batch that introduces it).

## 3. Current state vs M8

| M8 capability | Already exists | Needs extension | New architecture |
|---|---|---|---|
| **Solo trip** | A trip is created with its creator as the only member; expenses, Insights and `trips.budget_minor` already work for one person | Hide Balances and Repayments, and the "waiting for you" machinery, when there is exactly one account-holding member and no guests; show them again as soon as someone joins | none. Derived in the app, no schema change |
| **Daily spending, category Insights, trip total** | Day-wise Expenses and Insights (read-only) exist | Add average per day and a daily trend | none |
| **Overall trip budget** | `trips.budget_minor` (set on create/edit, shown on the overview and trip cards) | Progress, remaining, warnings, average daily spend | none for the overall budget |
| **Category budgets** | Planned only in `DATABASE_SCHEMA.md` (a `budgets` table); not in any migration | Table, RLS, UI | **new table + policies** |
| **Personal budget** | none | per-member private budget | **new, private by design** |
| **Personal expenses** | An expense with one payer who is the only sharer already moves nobody's balance, but every member can read it | Visibility column, privacy policy, balance and Insights filters, personal summary | **new privacy architecture** (RLS, functions) |
| **Owner-managed guest trips** | Guests, proxy rules R1 to R4b, claim links | A new, clearly labelled confirmation basis | **new financial-integrity architecture (approval needed)** |
| **Profile photos** | `profiles.avatar_path` column and grant, `Avatar` component, security rules for private buckets | Storage bucket, policies, upload UI, avatar display in lists | **new Storage + 2 dependencies (approval needed)** |
| **Dashboard** | Home lists trips by status | Cross-trip summary: current trip with spend vs budget, what is waiting for me, upcoming trips | one summary function (optional, see D7) |

## 4. M8 architecture

### 4.1 Solo trips
A trip is **solo** when it has exactly one active member with an account and no guests (derived, never stored). Solo trips show **Expenses | Insights | Budget** (no Balances, Repayments or settlement text). The moment a second person or a guest is added the full tabs appear. Nothing is lost because the data model is unchanged.

### 4.2 Personal expenses
**Rule:** an expense has a `visibility` of `shared` (default, today's behaviour) or `personal`.
- A personal expense has exactly one payer and one sharer, both its creator. It can never create an obligation, enter `trip_member_balances`, appear in the settlement plan, or change anyone's balance.
- **Private by default and by policy:** only its creator can read it. Admins cannot. Other members never see it, its amount, its category or its existence in any count or total. There is no sharing mechanism in M8 (a later, separately approved feature).
- The personal spending summary = my personal expenses + my allocated share of shared expenses (from the stored splits). **Repayments are never expenditure**, and a shared expense I paid counts only as my share, so nothing is counted twice. The summary is computed by one pure, tested function in `packages/core`.
- Enforcement is in the database (a policy on `expenses` and its child rows, a check that ties a personal expense to its creator, and the balance function ignoring personal rows), with tests that prove another member and an admin cannot read it.
- Guests have no account, so they cannot own personal expenses.

### 4.3 Budgets
A budget is a **planning value**, never a balance. Kept separate from spending, repayments and settlement.
- **Overall trip budget:** existing `trips.budget_minor`; shown with progress, remaining, a warning at an owner-set threshold (default 80 percent), and average daily spend (total divided by days elapsed, and a projection).
- **Category budgets:** `trip_category_budgets (trip_id, category_id, amount_minor)`; managed by admins, visible to members, compared to **shared** spending in that category.
- **Personal budget:** `trip_member_budgets (trip_id, member_id, amount_minor)`; private to the owner like personal expenses; compared with the personal spending summary.
- All comparisons are computed in core from rows the user is already allowed to read; no budget figure feeds any financial function.

### 4.4 Owner-managed guest trips (decision D1, needs your approval)
**Problem.** With one account and several guests (a family where only one person uses TripMate), the owner cannot settle with a guest: the rules forbid one admin acting on both sides, so a repayment between the owner and a guest cannot be confirmed (the accepted consequence in `M7_REPAYMENTS_DESIGN.md`, section 3.4).

**Options**
| | Option A: separate "owner-managed" trip mode | **Option B (recommended): a labelled confirmation basis on the repayment** | Option C: keep the current rule |
|---|---|---|---|
| Idea | Choose a mode when creating the trip | Keep one trip model. A repayment gains a `confirmation_basis`: `counterparty` (today) or `owner_attested`. The owner may attest only where no independent confirmer can exist | Tell users to add a second admin or have guests claim |
| Complexity for users | Another choice at creation; mode changes are confusing | None until they hit the situation; then one clear action | Blocks the family case |
| Integrity | Whole-trip bypass risk | Narrow, auditable, impossible on a collaborative trip | Highest |

**Recommended rules (Option B)**
1. `owner_attested` is allowed only when **every other active member is a guest** (the trip has exactly one account holder). A trip with a second account holder, even an ordinary member, cannot use it: that closes any bypass of the collaborative confirmation rules.
2. It is an explicit, separate action ("Record as settled by me"), never "confirm". The record, the history and every list show **"Recorded by the trip owner, not confirmed by the other person"**. It is never labelled independently confirmed.
3. It counts in the official balances (the owner is the sole authority on such a trip) and is flagged wherever it appears. Its `repayment.owner_attest` event keeps the actor, the represented guest and the reason.
4. **When a guest claims their spot or a second person joins:** no new attestations are possible from then on. Existing attested records stay, still labelled, still counted. The now-account-holding person (or a second admin) can ask for a correction through the normal reversal flow, which the new counterparty answers personally.
5. The existing R1 to R4b rules, the Participant rule and the override rules do not change for any collaborative trip.
6. Needs: one forward migration (basis column, one new function, trigger guards, events), database tests (including attempts to use it on collaborative trips), core and UI preview.

### 4.5 Profile photos
As in `PROFILE_PHOTO_PROPOSAL.md`, unchanged except the migration number (that document says "#13"; **#13 is now the guest-proxy fix below**, so photos become #16 or later).
- Private bucket `avatars`, path `{user_id}/{uuid}.jpg`, 512 KB and JPEG-only limits, `avatar_path` constrained to the owner's folder, read access for the owner and people sharing an active trip, short-lived signed URLs, 256-pixel centre crop re-encoded on the device (also strips EXIF).
- **Web first is possible with no dependency** (file input and canvas). **Native needs `expo-image-picker` and `expo-image-manipulator`** (both first-party Expo packages): approval needed (D6).
- Avatars shown in Profile, People, balance cards, repayment cards and the sidebar, loaded lazily with signed-URL caching to protect free-tier bandwidth.
- Free tier: about 30 KB per photo is roughly 30 MB per 1,000 users, so storage is fine; **bandwidth** is the real limit, handled by small images and caching. Check the current Supabase free-plan quotas before the beta.

### 4.6 Dashboard (Home)
Stay light. Three sections only: **Now** (the current trip with spent versus budget and today's spending), **Waiting for you** (a single line with the total of items needing my answer across my trips, linking to the trip that has them), **Coming up** (next trips). No charts on Home. The cross-trip count can be a client sum over my trips for a handful of trips, or one small read-only database function; decision D7.

### 4.7 Navigation
- **Keep** the five-item bottom navigation: Home | Search | Create Trip | Archived | Profile.
- **Inside a trip**, replace the growing row of tabs with a small **area switcher** (four areas), each area keeping its own short tab row:
  - **Finances:** Expenses | Balances | Repayments | Insights | Budget (Balances and Repayments hidden on solo trips).
  - **Itinerary:** (M9).
  - **People:** members, invites, roles (what the Trip page holds today).
  - **Essentials:** (M10) bookings, documents, packing.
- The trip overview becomes the hub: one card per area, with one primary action each. Admin tools are grouped under People. Correction and override tools stay on the payment screen, not on list screens.
- Until M9 exists, only Finances and People are shown, so nothing looks empty.

## 5. Dependencies, security and free tier
| Item | Dependency | Security | Free-tier note |
|---|---|---|---|
| Solo trips, budgets maths, dashboard | none | none new (existing RLS) | none |
| Category budgets | none | new RLS table | negligible |
| Personal expenses and budget | none | **new privacy policies; must be proven by database tests; AI and exports later must also respect them** | negligible |
| Owner attestation | none | **financial-integrity change; needs tests that it cannot be used on collaborative trips** | none |
| Photos | `expo-image-picker`, `expo-image-manipulator` (web needs none) | Storage policies, path check, signed URLs | storage small, **bandwidth is the watch item** |

## 6. Implementation and test plan for M8 (after approval)
Order: (1) core: solo detection, personal spending summary, budget maths, with unit and property tests; (2) database: personal-expense privacy (#14), budgets (#15), owner attestation (#16), photos (#17), each with PGlite tests including negative and cross-user cases, run when a migration changes; (3) services and queries; (4) UI by area (Finances, then dashboard, then People/photos); (5) fake-backend browser scenarios for each new screen and for the solo and managed-trip variants, at 320/360/390 widths in Light and Dark; (6) one broad regression at the end; (7) documentation updated along the way; (8) a short live verification script for the new database functions, run by you, with opt-in writes on a `ZZ Test` trip as before; (9) native-device pass on the new screens.
Migrations are applied to the live project by you only after review.

## 7. Decisions for you (one pass)
| # | Decision | Recommendation |
|---|---|---|
| D1 | Owner-managed model | **Option B** (labelled `owner_attested`, one-account trips only, never "confirmed") |
| D2 | Personal expenses | Private to the creator, hidden from admins, no sharing in M8 |
| D3 | Personal budget | Private to its owner, like personal expenses |
| D4 | Category budgets | Admin-managed, visible to members, compared with shared spending only |
| D5 | "My spending" definition | Personal expenses + my share of shared expenses; repayments excluded |
| D6 | Photos: dependencies | Approve the two Expo packages; otherwise web-only first |
| D7 | Dashboard "waiting for you" | Client sum for now; add one database function only if trips per user grow |
| D8 | Solo trips | Derived in the app, no schema change |
| D9 | Early release | Closed beta R1 after M8 with the release gate in section 2 |
| D10 | Apply migration #13 (guest proxy side conflict) | Apply it **before** closing M7 (see `M7_CLOSEOUT.md`) |

## 8. Later batches: intent and guardrails (summary)
- **M9** itinerary and money complement each other: an approved hotel proposal becomes an itinerary item and a **planned** cost; an actual expense is recorded separately and feeds actual spending. Estimates never create financial records on their own.
- **M10** documents are private by default; per-document sharing with named members; signed URLs only; size and type limits; check free-tier storage and any maps or push provider quotas before choosing them.
- **M11** Supabase stays the authority. Offline entry is a local queue validated by the server on sync, with version conflicts shown to the person. Repayment confirmation, membership changes, invitation approval and overrides **require connectivity**. Screens distinguish cached, pending-sync and server-confirmed data.
- **M12** AI prepares drafts that the person reviews; the deterministic engine and the database stay the only authority. AI never authorises repayments, changes permissions, invents prices or saves unreviewed records; private personal expenses are excluded from any context sent to a model unless the owner asks. Provider choice follows a cost, privacy and free-tier review, and uses structured tool calls over existing queries before considering retrieval infrastructure. Vision is only needed for receipts.
- **M13** the production list in section 2 plus performance, indexes, accessibility audit, monitoring, backups and recovery, store/web deployment, and legal content.

## 9. Standing production items
ADR-054 rate limiting (mandatory before public access); consistent-snapshot evaluation for paged expense and repayment reads (detection exists, a database snapshot does not); account recovery and deletion; storage security; legal and contact content; deployment requirements.
