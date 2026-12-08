# M8 architecture: owner attestation, pre-trip and post-trip expenses, and the consolidated decisions

Status: **IMPLEMENTED LOCALLY (not applied to live Supabase, not committed). See the private development notes for the review, application order and live checks.** The design below is kept as approved; where the build differs, the difference is listed here: (1) the permanent collaborative marker is the table `trip_collaboration`, not a `trips.collaborative_since` column (a column bumped the trip version on every join); (2) the in-trip action count on Home is a client sum with the approved failure behaviour; (3) migration numbers are #14 expense dates, #15 personal expenses and budgets, #16 owner attestation, #17 profile photos; (4) the expense-date decision is ADR-072 (ADR-071 is the navigation note). Decisions D1 to D10 in the private development notes are approved by the owner (D1 subject to the safeguards below; D6 approves `expo-image-picker` and `expo-image-manipulator`; D7 requires that an incomplete count is never shown as authoritative). Section 6 lists the few consequential questions that remain, together.

## 1. How trips are classified (derived in the app; no stored "mode")

| Situation (active members) | Experience | Repayments |
|---|---|---|
| **Solo:** exactly one member, no guests | Expenses, Insights, Budget. No Balances or Repayments tabs and no settlement vocabulary | none exist |
| **Owner-managed group:** exactly one account holder and at least one guest, and the trip has **never** had a second account holder | Guest splitting stays. Settlement and the owner-attestation action are shown, with plain-language verification status | owner may attest (section 2) |
| **Collaborative:** a second account holder is or has ever been a member | Existing independently confirmed workflow, unchanged | counterparty confirmation only |

A solo trip that gains a guest becomes owner-managed; a person added or a guest who claims makes it collaborative, permanently for attestation purposes (section 2.4). Contextual screens only: no new settings.

**Upcoming, ongoing and completed trips stay fully financial.** Verified in the code: `canAddExpense` and the database refuse only non-members and archived trips; timeline phase never restricts expenses or repayments. This is kept, and M8 adds a regression test that locks it. Archiving remains the deliberate restriction, with its approved exceptions.

## 2. Owner-attested repayments (D1 with safeguards)

### 2.1 What it is
A **third way to settle**, never "confirmed by the other person". A repayment is created and attested by the sole account holder in one database call (`create_attested_repayment`), which writes the normal create event and a separate `repayment.attest` event. The existing **four states are unchanged** (pending, confirmed, rejected, cancelled): an attested repayment ends **confirmed**, and a new column `confirmation_basis` (`counterparty` default | `owner_attested`) says how. The basis is shown everywhere, so the status line reads **"Confirmed (recorded by the trip owner, not confirmed by the other person)"**.

### 2.2 Eligibility (all evaluated by the database, under the trip row lock, at attestation time)
1. The caller is an active admin and the **only** active account holder; every other active member is a guest.
2. no row in `trip_collaboration` (section 2.4).
3. The trip is not archived.
4. Both parties are active members of the trip (owner and guest, or two guests; there is no independent party who could confirm).
5. Normal authoritative capacity: `repayment_capacity` including reservations, same message and maximum as today. The balance invariants, the deferred Rule I-1 check and the zero-sum check run exactly as for a confirmation, in the same transaction.

### 2.3 Provenance and presentation
- `confirmation_basis` is **immutable** once set (trigger); nothing can update it to `counterparty`. Reversals, claims, role changes and member removals never touch it.
- Lists, details and history show a distinct label; the Balances tab shows one line, "N payments were recorded by the owner and are not independently confirmed", when any exist. Insights and spending are unaffected.
- Events: `repayment.create` then `repayment.attest` (actor = owner, represented = the guest party or parties, the owner as an explicit reason code `owner_attested`). Append-only as today.

### 2.4 When the trip stops being owner-managed (the irreversible marker)
- A row in the new table `trip_collaboration`, **created once, never changed or removed**, by a trigger on `trip_members` (insert, or update of `user_id` or `status`) when a second account-holding member exists. It covers every path: invitation accept, join approval, guest claim, admin add.
- **Migration backfill:** mark every trip that has ever had two distinct account holders (former members stay in `trip_members`, so the history is available).
- Consequences: removing the other account holders later does **not** restore attestation; a **guest claim never converts** an attested payment into an independently confirmed one (the basis column is untouched); the claimed person simply sees the label and can ask for a correction through the normal flow.
- **Races:** attestation, invitation accept, join approval and claim all take the trip row lock (`select ... for update`) first, in the existing lock order. Whichever commits first wins: an attestation that wins stays recorded and labelled forever; a join that wins sets the marker before the attestation can read it, so the attestation is refused with `attestation_not_available`. Covered by database tests (sequential, with the marker set between steps) and by a live two-session script like the M7 races.

### 2.5 Correcting an owner-attested repayment (convenient and auditable)
- **While the trip is still owner-managed:** the owner can **undo** an attested repayment in one action with a required reason (`reverse_attested_repayment`): it applies a reversal immediately (status `applied`, flag `owner_applied`), with event `reversal.owner_apply`. The original stays in the record, labelled, and stops counting in balances. Same invariants as any applied reversal. Only for `owner_attested` repayments; never for counterparty-confirmed ones.
- **After the trip becomes collaborative:** the owner can no longer undo alone. The **normal reversal flow** applies (request, answered personally by an account holder or by an independent admin for a guest, 14-day override rules). A claimed guest therefore answers for themselves.
- Accepted limitation: after the trip becomes collaborative, a correction between the owner and a still-unclaimed guest needs an independent admin, as for any collaborative trip (the existing, accepted rule). Promoting a member or a claim provides one.

### 2.6 What does not change
ADR-066 R1 to R4b, the Participant rule, the override rules, migration #12 and #13, and the confirmation workflow on collaborative trips. The attestation functions are refused on any trip that has ever been collaborative.

### 2.7 Tests required
Database: eligibility matrix (solo owner with guests allowed; second account holder refused; former second account holder refused; archived refused; guest-to-guest allowed; not-admin refused); capacity and reservations; invariants and zero-sum; basis immutability; claim does not change the basis; marker set by every join/claim path and never cleared; reversal by the owner only for attested records and only before collaboration; normal reversal flow after. Browser (fake backend): labels, the Balances line, the owner action present only in the owner-managed context, absent when collaborative. Live: a short opt-in script for the join-versus-attest race.

## 3. Pre-trip and post-trip expenses (revises one ADR-043 mechanism; new ADR-072)

### 3.1 Current behaviour and the constraint
Expenses must have `spent_on` inside the trip's dates (checked in create, update and restore), and ADR-043(a) makes `update_trip` refuse a date change that would leave an expense outside. Advance bookings (hotels, tickets) and legitimate post-trip charges are therefore impossible today.

### 3.2 Proposed rule (new ADR-072; the intent of ADR-043(a), consistency, is kept)
- An expense date may fall in a **bounded window around the trip: up to 365 days before the start and up to 180 days after the end.** The bounds stop typos and garbage dates while covering real advance and settlement charges.
- `update_trip` no longer refuses a date change merely because an expense becomes "before" or "after"; it refuses only if an expense would fall **outside the allowed window** of the new dates, with the same clear message and tests. Sections simply reclassify.
- Create, update and restore use the same window. Existing expenses stay valid (every existing date is inside the trip dates, which is inside the window). No data migration.
- Currency and archive rules (ADR-043(b), (c)) are unchanged. This needs one forward migration that changes the date check in the expense functions and `update_trip`; **it is consequential (financial date rule), so it is included in this design for your approval (D11, section 6).**

### 3.3 Display and totals
- Expenses are grouped **Before the trip**, **Day 1 to Day N**, **After the trip**; the two extra sections appear only when they have expenses. Day numbering is unchanged (Day 1 is the start date).
- Every legitimate expense counts in every total regardless of section: trip total, Insights, shared and personal spending, budget progress. Average daily spend divides by the trip's days elapsed during the trip (days from the start to today or the end), while pre- and post-trip amounts are included in the total and shown as their own lines so the average is not distorted.
- Personal spending (D5) and category budgets include pre- and post-trip expenses. Future itinerary items (M9) can attach to pre-trip bookings through their date.

## 4. Other M8 areas (decisions D2 to D8 as approved)
- **Personal expenses and budgets:** private to the creator, hidden from admins, enforced by database policies, with tests that another member and an admin cannot read them; excluded from balances, settlement, shared Insights and every count visible to others. Guests cannot own personal expenses.
- **Category budgets:** admin-managed, visible to members, compared with shared spending only. **Personal budget:** private. Budgets are planning values and never enter balances.
- **My spending (D5):** personal expenses + my allocated share of shared expenses; repayments excluded; no double counting.
- **Dashboard (D7):** three light sections (Now, Waiting for you, Coming up). The action count is a client aggregation over my trips. **If any trip's query fails, the count is shown as unavailable ("could not load for N trips", with retry), never as a smaller authoritative number.**
- **Profile photos (D6):** the private development notes as written. Dependencies: `expo-image-picker` and `expo-image-manipulator`, installed with `npx expo install` so versions match the installed Expo SDK, then the lock file regenerated and verified with a clean `npm ci` (as done in `6aa83b6`) before any commit. Private bucket, owner-only path check, signed URLs, 256-pixel JPEG re-encode.
- **Navigation:** five-item bottom navigation unchanged; inside a trip, an area switcher (Finances, People now; Itinerary and Essentials later); solo trips hide Balances and Repayments; admin tools grouped under People.

## 5. Migrations for M8 (all forward-only, applied by you after review)
| # | Content | Why it needs approval |
|---|---|---|
| #13 | guest proxy side conflict (written, tested, **already approved for application**) | M7 close-out |
| #14 | expense date window (ADR-072) | financial date rule |
| #15 | personal expenses, personal and category budgets (visibility, RLS, balance and read filters) | privacy |
| #16 | owner attestation (`confirmation_basis`, the `trip_collaboration` marker table with its trigger and backfill, the two functions, guards, events) | financial integrity |
| #17 | avatars bucket and policies, `avatar_path` check | storage security |

## 6. Remaining consequential decisions (answer together)
| # | Decision | Recommendation |
|---|---|---|
| D11 | Expense date window: 365 days before the start and 180 days after the end, with `update_trip` refusing only dates that push an expense outside that window (new ADR-072) | Approve |
| D12 | An attested repayment counts in official balances immediately | Approve (the owner is the only authority on such a trip) |
| D13 | Guest-to-guest repayments may be attested by the owner | Approve (no independent party exists) |
| D14 | Owner can undo an attested repayment alone only until the trip becomes collaborative; afterwards the normal reversal flow | Approve |
| D15 | The "collaborative" marker is permanent, including backfill from membership history | Approve |

If you approve D11 to D15 together with the rest, M8 can be implemented as one batch after M7 closes. No other open architecture questions remain.

## 6a. Final review additions (local)
Private-expense existence oracle removed; private expenses outside the window after a trip-date change stay accessible and counted (ADR-074a); a genuine-concurrency live script for attestation versus join, claim and undo (`scripts/live-m8-attestation.ts`, see the private development notes) is prepared and not run.

## 7. Implementation order and testing (unchanged from the proposal, with these additions)
Core and derived logic first (classification, spending summary, budget maths, date sections), then migrations #14 to #17 with database tests after each, services, UI by area, one fake-backend browser pass with the new scenarios, one broad regression at the end, live scripts for the attestation race and the date window run by you, and a native pass. Documentation (architecture log, schema, API, security, progress) is updated in the same changes.
