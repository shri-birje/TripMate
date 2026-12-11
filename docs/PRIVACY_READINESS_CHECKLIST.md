# Privacy-readiness checklist (DPDP Act 2023, Rules 2025, Apple, Google Play)

Date: 2026-12-02. This maps requirements to what TripMate **actually does today** and what is still an operational or legal obligation. **It is not a claim of compliance.** The existence of a screen does not make TripMate compliant. Sources and commencement dates: `DPDP_AND_STORE_REQUIREMENTS.md` (read from official Gazette PDFs; items marked UNVERIFIED there stay unverified here).

Key timing fact from that research: the main DPDP duties (notice, consent, security, breach, erasure, children, rights, grievance) are **scheduled for about 13 May 2027** and are **not in force** at 2026-12-01. Build to them now. Apple and Google Play requirements **are in force now**.

Legend: **Done** = implemented and tested locally. **Partial** = some of it exists. **Open** = not built. **Owner** = needs real-world information or a decision from the operator.

## A. DPDP Act and Rules

| Requirement | Reference | Status | What exists / what remains |
|---|---|---|---|
| Notice before or with a consent request, itemised, in plain language | s.5, Rule 3 | Partial | Draft Privacy policy page lists data, purposes, processors; signup and the gate link it. **Owner:** operator identity, retention, region, final wording, an Eighth-Schedule-language option |
| Consent: specific, unbundled, affirmative, easy to withdraw | s.6 | Partial | Three separate required confirmations plus a separate optional marketing choice, all unchecked; withdraw optional consent in Privacy and data; server-recorded per version (#18). **Open:** consent for any future analytics; a proper withdrawal path for *required* processing = account deletion (not built) |
| Proof of notice and consent | s.6(10) | Done (draft versions) | `legal_acceptances` per person, version and time; no IP stored. **Owner:** real versions replace the draft placeholders |
| Reasonable security safeguards | s.8(5), Rule 6 | Partial | Row-level security, private Storage, no secrets in app, passwords hashed by Auth, hardened privileges (SECURITY_ARCHITECTURE.md). **Open:** access logging, processor contract review, backup encryption |
| Breach intimation (users and Board, 72-hour report) | s.8(6), Rule 7 | Open | **Owner:** incident runbook and contacts |
| Accuracy, completeness | s.8(3) | Partial | Users edit profile and records; financial corrections follow ADR-066/070 |
| Erasure when consent withdrawn / purpose served; processors too | s.8(7) | Open | Architecture proposed (`ACCOUNT_DELETION_ARCHITECTURE.md`), awaiting approval. Nothing destructive exists |
| Retention limits and 1-year log retention | s.8(7), Rule 8(3) | Open | **Owner:** decide periods; none is stated anywhere as fact |
| Publish contact of the responsible person | s.8(9), Rule 9 | Open | Contact and Privacy rights pages exist as drafts with `[TO BE SUPPLIED]` markers. **Owner:** real contact |
| Grievance redressal, response within 90 days | s.8(10), s.13, Rule 14(3) | Open | Draft page; **Owner:** officer, process, timeline |
| Children: verifiable parental consent; no tracking | s.9, Rule 10 | Partial | 18+ self-declaration recorded; no analytics; guest name-only (CHILDREN_AND_FAMILY_PRIVACY.md). **Owner:** legal opinion on guest first names |
| Right to information about personal data | s.11 | Partial | Privacy and data shows account info and agreements; Download my data gives everything the person may see |
| Right to correction and erasure | s.12 | Partial | Correction through Profile and in-trip editing. Erasure: Open (see above) |
| Right of grievance | s.13 | Open | See above |
| Right to nominate | s.14 | Open | **Owner/legal:** decide mechanism; not built |
| Cross-border transfer | s.16, Rule 15 | Open | **Owner:** Supabase region and hosting region must be recorded in the notice; no restriction found notified |
| Significant Data Fiduciary duties | s.10 | Not expected | Unlikely to apply to a small app; confirm with a lawyer |

## B. Apple App Store (in force now; applies only when an iOS build is submitted)

| Requirement | Status |
|---|---|
| In-app account deletion (5.1.1(v)) | Open: awaiting deletion approval |
| Sign in with Apple, or an equivalent privacy-preserving login, when Google login is offered (4.8) | **Open and required for iOS.** Google is added on web and Android only for now. A paid Apple Developer account is needed |
| Privacy policy URL; App privacy details (nutrition label) | Open: **Owner** supplies final policy URL; label to be completed from the data inventory |
| iOS NOT RUN | No iOS build or device verification has been done |

## C. Google Play (in force now; applies when an Android build is submitted)

| Requirement | Status |
|---|---|
| Account deletion: in-app path **and** a public web link | Open (pages drafted; flow awaiting approval) |
| Data safety form, accurate | Open: from the data inventory below, **Owner** completes |
| Target API level 36 for new apps and updates (since 2026-08-31) | Open: not yet checked against the Expo SDK 58 build settings |
| Android native build | Not built or tested here; Google sign-in needs a development build |

## D. Data inventory (what the app actually stores)

Account email and password hash (Supabase Auth; Google identity if used); profile name, UPI ID, currency, theme, optional profile photo (private Storage); trips, members (including guest names), invitations and join requests; expenses, splits, payers, revisions, private expenses, budgets; repayments, reversals and events; legal acceptances and optional consents; sign-in session in device storage; pending invite and consent hints in browser storage (cleared on use). **No analytics, advertising or tracking SDKs.** Processors: Supabase (database, Auth, Storage), the web host (to be named), Google (only if Google sign-in is enabled). Region of each: **Owner to record.**

### Third-party disclosure: destination and place search

When a person types in a destination or place search box, the typed text is sent to Open-Meteo's geocoding API (geocoding-api.open-meteo.com, GeoNames data) to suggest matches. Only the typed text is sent, after at least 3 characters: no account, name, trip, member or device identifier. As with any web request, the service sees the requester's IP address. The feature is optional (manual entry always works and nothing is sent unless the person types in the box) and TripMate keeps no record of searches; only the place the person chooses to save on a trip is stored. The Privacy policy draft (in-app, section "Destination and place search") discloses this. **Owner:** confirm the operator's position on the service's own terms and add Photon to the final processor list; if search is ever moved to a paid or self-hosted geocoder, update this note and the policy.

### Requirement before public production launch: planning data in the personal data export

The personal data export must include the person's own planning data (personal packing items, tasks assigned to or created by them, activities, shared packing items and polls they created, and their own votes) without exposing other members' ids or private data. It does not block the restricted portfolio demonstration. Poll results show counts only and individual votes stay hidden, but polls must not be described as anonymous, because totals in a small group can reveal how a member voted. Details: `docs/LEGAL_VERSIONING_BEFORE_LAUNCH.md`.

## E. What must be supplied before public launch

Legal operator name and address; support and grievance contacts; approved Terms, Privacy notice and cookie notice with real version labels; retention periods; backup policy; Supabase and hosting regions; incident runbook; decisions D1-D9 (deletion) and D-C1 to D-C3 (children); a lawyer's review of everything above.

## Added 2026-12-10: trip cover photos, photo cropping, keeping screens current

- **Signed picture links (2026-12-11):** private pictures are shown through links that expire after 15 minutes (previously one hour); a former member keeps access to an already-issued link for at most that long.
- **Destination search (2026-12-11):** states, countries and major places are answered from a dataset bundled in the app (GeoNames, CC BY 4.0), so no text is sent for them; other typed text still goes to Open-Meteo (see `docs/PLACES_DATA.md`).
- **Trip cover photos (migration #27, not yet applied):** a trip administrator may upload a photo. It is re-encoded on the device (1280 x 720 JPEG, at most 900 KB; camera and location metadata removed), stored once per trip in the private `trip-covers` bucket, and shown through one-hour signed links to current members only. Former members lose access; the replaced file is deleted; a failed upload can leave one small unreferenced file (listing query in `docs/M27_M30_MIGRATION_RUNBOOK.md`). **Launch requirement:** the final privacy text must name cover photos (added to the draft policy now), say that trip members (not only the uploader) can see them, state a retention period, and advise people not to upload photographs of others without their agreement. Account deletion and data export must include or remove cover files for trips the person administers (see `docs/ACCOUNT_DELETION_ARCHITECTURE.md`; not yet implemented).
- **Photo cropping** happens entirely on the device before anything is uploaded; cancelling uploads nothing.
- **Keeping screens current** uses ordinary reads (ADR-088); no new data is sent anywhere, no persistent connection, nothing private in event payloads. No privacy-policy change is required for it.
- **Destination search** now uses Open-Meteo's geocoding API (ADR-087); the processor change is reflected in the draft policy and must be in the final one.
