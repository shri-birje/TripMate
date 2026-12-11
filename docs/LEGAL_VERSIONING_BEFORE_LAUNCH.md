# Legal text, versioning and acceptance: decisions before public launch

Status: **decisions to confirm; nothing here is enabled.** Legal enforcement stays OFF (`legal_config.enforce = false`). This note records what the
M9 privacy-text change does and does not trigger, and what has to be decided and done at launch.

## 1. How acceptance works today (read from the code)
- `legal_documents(kind, version, is_current)`: one current row per kind (`terms`, `privacy`), seeded as `0.1-draft` by migration `20261202100000_legal_acceptance.sql`.
- `legal_acceptances`: one row per person, kind and **version**. Acceptance is per version: a new `is_current` version means everyone is asked again.
- `LegalGate` / `legalService` compare what the person accepted against the rows where `is_current` is true; `accept_legal` refuses a version that is not current.
- `legal_config.enforce` is **false**. While it is false, nobody is gated in the app and the server-side checks (`legal_enforcement_check`, called when trips and expenses are created or edited) do nothing.
- The text people read is a TypeScript constant in `apps/app/src/features/site/siteContent.ts` (it says "Version: draft 0"). It is **not** tied to the database rows: changing the text changes nothing in the database, and changing the rows does not change the text.

## 2. What the M9 text change triggers
M9 added a "Destination and place search" section to the in-app privacy page and listed the planning data (itinerary, packing, tasks, polls). In short: the
text you type into the destination search box is sent to Open-Meteo's geocoding API (geocoding-api.open-meteo.com, GeoNames data); the typed text only, plus the IP address any web request
exposes; it is optional because manual entry always works; TripMate stores only a place the person chooses to save.

- **No re-acceptance is triggered.** No version row was inserted or moved, and enforcement is off.
- **Decision (recommended): do not bump a version for M9 alone.** The documents are still `0.1-draft`, nobody has accepted a real version, and the product is not public. Finalise all text first, then publish one launch version (section 3).

## 3. Launch procedure (a separate, later migration; not part of M9)
1. Finalise the Terms and Privacy text (legal review; real operator name and contact details; retention; processors including Open-Meteo/GeoNames, Supabase, hosting, any email provider).
2. Choose the version labels (for example `1.0`) and the effective date.
3. One migration: set the previous rows `is_current = false` first (a unique index allows one current row per kind), then insert the new `terms` and `privacy` rows with `is_current = true`.
4. Update the version label and date in `siteContent.ts` to the same strings (they are separate today, so check by hand; a small unit test comparing them to the seed would prevent drift).
5. Test on a throw-away account: the gate appears once, acceptance is recorded, trips can be created afterwards.
6. Only then set `legal_config.enforce = true` (last step). Everyone, including existing testers, is asked again at next sign-in.

## 4. After launch: when to bump
- **New version row required:** a new third-party processor or place-search provider, a new category of personal data, a new purpose, a change in retention, a change in who the controller is.
- **No bump (update the "last updated" date only):** spelling, layout, clarifications that change no meaning.
- Moving `is_current` is what forces re-acceptance; make that a deliberate release decision with a named owner.

## 5. Open decisions for you
1. **Gate planning writes too?** The existing server-side hook (`legal_enforcement_check`) covers trip and expense creation and edits. The planning functions do not call it. With enforcement on, the app UI is already blocked for someone who has not accepted, but a direct API call could still write planning data. Recommended: add the same one-line check to the planning write functions in the launch migration (small and consistent). Not done in M9.
2. **Personal data export must include planning data: a requirement before PUBLIC production launch.** It does not block the restricted portfolio demonstration. Today `packages/core/src/dataExport.ts` exports trips, expenses, repayments and the budget only. Before public launch it must also include, for the signed-in person: their own personal packing items; tasks assigned to them or created by them; activities, shared packing items and polls they created; and their own votes (poll question and the option chosen). It must never output other members' user ids (`created_by` columns are user ids: map them to names or drop them) or anyone else's personal packing items or votes. Account deletion (not implemented) needs matching rules: see `docs/ACCOUNT_DELETION_ARCHITECTURE.md`.
3. **In-product notice for place search:** the suggestion list already carries the "Place search by Open-Meteo.com (GeoNames data)" line. A one-line note near the search box naming the provider is optional.
4. **Geocoder at scale:** Open-Meteo's free geocoding API is for non-commercial use with fair-use limits; move to its commercial plan or another provider before commercial or heavy traffic, and update the privacy text if the provider changes (that is a processor change, see section 4).
