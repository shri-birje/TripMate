# DPDP Act / Rules and App Store Requirements for TripMate

Research date: 2026-12-01. This is a factual research note, NOT legal advice and NOT a claim of compliance. Items I could not verify from an official source are marked UNVERIFIED. Analysis (as opposed to quoted fact) is labelled ANALYSIS.

Primary official documents actually read in full (downloaded from meity.gov.in as Gazette PDFs):

- DPDP Act 2023 (Gazette text): https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf
- G.S.R. 843(E), 13 Nov 2025, commencement of the Act: https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf
- G.S.R. 846(E), 13 Nov 2025, DPDP Rules 2025: https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf
- G.S.R. 892(E), 10 Dec 2025, corrigendum to the Rules (typographic only): https://www.meity.gov.in/static/uploads/2025/12/3c7ebbae0e5456f493f486e6845df86b.pdf
- S.O. 5458(E), 5/6 Oct 2026, Removal of Difficulties Order 2026: https://www.meity.gov.in/static/uploads/2026/10/daf495a7b5798a3dfa72a944b51fc176.pdf
- PIB explainer on the Rules: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf

Note: MeitY PDFs return HTTP 403 to some automated fetchers; they download with a normal browser user agent.

---

## (a) Summary table

"In force now" is as of 2026-12-01.

| Requirement | In force now? | Source | What TripMate must do |
|---|---|---|---|
| DPDP Act ss.3-17 (applicability, notice s.5, consent s.6(1)-(8),(10), Data Fiduciary duties s.8, children s.9, rights ss.11-14, exemptions s.17) | NO. Scheduled 18 months after G.S.R. 843(E) (13 Nov 2025), i.e. about 13 May 2027 (computed; some sources say 14 May) | G.S.R. 843(E) cl.(c) | Build to these now; do not assume a grace period beyond May 2027. |
| Act s.6(9) (Consent Manager registration) and s.27(1)(d) | YES since about 13 Nov 2026 (one year) | G.S.R. 843(E) cl.(b) | Not relevant unless TripMate uses a Consent Manager (not required by law). |
| Rule 4 (Consent Manager registration/obligations) | YES since about 13 Nov 2026 | Rules r.1(3) | None for TripMate. |
| Rules 1, 2, 17-21 (title, definitions, Data Protection Board machinery) | YES since 13 Nov 2025 | Rules r.1(2) | None directly. |
| Rules 3, 5-16, 22, 23 (notice, security, breach, retention, contact, parental consent, rights, grievance, cross-border) | NO. Scheduled 18 months after publication, about 13 May 2027 | Rules r.1(4) | Implement before then (see sections 2-3). |
| Notice (Act s.5, Rule 3) | Scheduled May 2027 | Act s.5; Rules r.3 | Standalone itemised notice with purposes, withdrawal/rights/complaint links; English or Eighth Schedule language option. |
| Consent and withdrawal (s.6) | Scheduled May 2027 | Act s.6 | Specific, unbundled, affirmative consent; withdrawal as easy as giving; keep proof of notice+consent (s.6(10)). |
| Security safeguards (s.8(5), Rule 6) | Scheduled May 2027 | Act s.8(5); Rules r.6 | Encryption/masking, access control, access logs, backups, 1-year log retention, processor contracts. |
| Breach intimation (s.8(6), Rule 7) | Scheduled May 2027 | Rules r.7 | Incident runbook: notify each affected user without delay; notify Board without delay and detailed report within 72 hours. |
| Erasure on withdrawal / purpose served (s.8(7)) | Scheduled May 2027 | Act s.8(7) | Delete personal data and make processors delete, subject to legal retention. |
| 1-year minimum retention of processing logs (Rule 8(3)) | Scheduled May 2027 | Rules r.8(3) | Keep logs one year, then erase. |
| Contact info of responsible person (s.8(9), Rule 9) | Scheduled May 2027 | Rules r.9 | Publish in app and on website. |
| Grievance redressal (s.8(10), s.13, Rule 14(3)) | Scheduled May 2027 | Rules r.14(3) | Publish mechanism and a response period not exceeding 90 days. |
| Rights of access/correction/erasure/nomination (ss.11-14, Rule 14) | Scheduled May 2027 | Act; Rules r.14 | Publish means to request; build export, correct, delete flows; nomination means. |
| Verifiable parental consent (s.9, Rule 10) | Scheduled May 2027 | Act s.9; Rules r.10 | See topic 4: design so children's data is not collected as account holders; legal review of guest entries. |
| Ban on tracking/behavioural monitoring of children (s.9(3)) | Scheduled May 2027 | Act s.9(3) | No analytics/ad SDK profiling attached to children's names. |
| Cross-border transfer (s.16, Rule 15) | Scheduled May 2027; no country restriction notified as far as found | Act s.16; Rules r.15 | Record where Supabase data lives; watch for notifications. |
| Apple: in-app account deletion (5.1.1(v)) | YES (long-standing) | Apple guidelines + support page | In-app delete of entire account record and personal data; revoke Sign in with Apple tokens. |
| Apple: Sign in with Apple equivalent (4.8) | YES | Apple guidelines | If Google login is offered as primary login, also offer an equivalent privacy-preserving login. |
| Apple: App privacy details (nutrition label) + privacy policy URL | YES | Apple app-privacy-details page | Declare all data incl. SDKs; keep updated. |
| Google Play: in-app deletion path AND web deletion link | YES (enforced after 31 May 2024) | Play help 13327111 | In-app path plus a public web page for deletion requests; declare in Data safety. |
| Google Play: Data safety form + privacy policy link | YES | Play help 10787469 | Complete accurately for all SDKs; keep updated. |
| Google Play: target API 36 for new apps/updates | YES from 2026-08-31 (extension to 2026-11-01 now expired) | Play help 11926878 | Target Android 16 (API 36). |

---

## (b) Per-topic details

### 1. Digital Personal Data Protection Act, 2023

Act text: https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf (enacted 11 Aug 2023, Act 22 of 2023).

**Commencement (primary source G.S.R. 843(E), 13 Nov 2025):**

- On publication (13 Nov 2025): s.1(2), s.2, ss.18-26 (Board), s.35, ss.38-43, s.44(1) and (3).
- One year after publication: s.6(9) (Consent Manager registration) and s.27(1)(d). That date has passed (about 13 Nov 2026).
- Eighteen months after publication: ss.3-5, s.6(1)-(8) and (10), ss.7-10, ss.11-17, s.27 except (1)(d), ss.28-34, 36, 37, s.44(2). That is about 13 May 2027 and is NOT yet in force on 2026-12-01.
- Source: https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf
- The exact calendar day (13 vs 14 May 2027) depends on how "eighteen months from publication" is counted. The Gazette is dated 13 Nov 2025 (stamped CG-DL-E-14112025 on 14 Nov). Treat 13 May 2027 as the conservative date. This is a computation, not a stated date.

**s.3 applicability.** Applies to digital personal data processed in India, and outside India if connected with offering goods/services to people in India. Does not apply to personal data processed by an individual for a personal or domestic purpose (s.3(c)(i)). Source: Act text above.

ANALYSIS: the personal/domestic exemption plausibly covers a user privately noting a friend's name in their own records, but TripMate (an organisation hosting that data on its servers and making it shared among trip members) is itself the Data Fiduciary and is not covered by that exemption. UNVERIFIED by any official guidance; lawyer question below.

**s.5 notice.** Every consent request must be accompanied or preceded by a notice stating: (i) the personal data and purpose, (ii) how the person can exercise rights under s.6(4) and s.13, (iii) how to complain to the Board. Option to read the notice in English or any Eighth Schedule language (s.5(3)). Rule 3 adds: notice must be understandable independently of other information, itemised description of data, specified purposes and specific description of goods/services, and a communication link plus means to withdraw consent (with comparable ease), exercise rights, and complain to the Board.

**s.6 consent and withdrawal.** Consent must be free, specific, informed, unconditional, unambiguous, by clear affirmative action, limited to data necessary for the specified purpose (s.6(1)). Requests in clear plain language with the option of English/Eighth Schedule language and contact details of a DPO or authorised person (s.6(3)). Right to withdraw at any time with comparable ease (s.6(4)); on withdrawal the Fiduciary ceases processing within a reasonable time and causes processors to cease (s.6(6)). The Fiduciary bears the burden of proving notice and consent (s.6(10)).

**s.7 legitimate uses** include use for the specified purpose for which the person voluntarily provided data and has not indicated non-consent (s.7(a)). ANALYSIS: this may matter for data a user voluntarily gives to operate the app; UNVERIFIED how it applies to third-party names entered by another user (see topic 4).

**s.8 Data Fiduciary obligations.**
- s.8(1): responsible for compliance including for processors; s.8(2): processors only under a valid contract.
- s.8(3): ensure completeness, accuracy and consistency if data is used to make a decision affecting the person or disclosed to another Fiduciary.
- s.8(4): appropriate technical and organisational measures.
- s.8(5): reasonable security safeguards to prevent personal data breach (Rule 6 details below).
- s.8(6): intimate the Board and each affected person of a breach, in prescribed form (Rule 7).
- s.8(7): erase personal data on withdrawal of consent or when the purpose is no longer served, whichever earlier, unless law requires retention; cause processors to erase. s.8(8): purpose deemed no longer served if the person does not approach the Fiduciary or exercise rights for a prescribed period (Third Schedule, below).
- s.8(9): publish business contact of DPO (if applicable) or a person able to answer questions. s.8(10): effective grievance redressal mechanism.

**s.9 children.** "Child" means an individual under 18 (s.2(f)). s.9(1): before processing any personal data of a child, obtain verifiable consent of the parent/lawful guardian in the prescribed manner. s.9(2): no processing likely to cause detrimental effect on well-being. s.9(3): no tracking or behavioural monitoring of children or targeted advertising directed at children. s.9(4): exemptions by class/purpose (Rule 12, Fourth Schedule). s.9(5): Government may notify age above which a Fiduciary is exempt where processing is verifiably safe. Penalties for children-related breaches can reach INR 200 crore per PIB (https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf).
- The Removal of Difficulties Order (S.O. 5458(E)) changed only the wording of s.9(1) ("child or of a person with disability") and s.10(2)(c)(ii) ("data audit"). It describes the changes as textual and editorial, and says Rules are unchanged. Source: https://www.meity.gov.in/static/uploads/2026/10/daf495a7b5798a3dfa72a944b51fc176.pdf

**s.11 right to information.** On request, a person who has given consent (including under s.7(a)) can get a summary of personal data processed and processing activities, identities of all other Fiduciaries/Processors it was shared with and a description of the data shared, and other prescribed information.

**s.12 correction and erasure.** Right to correction, completion, updating (s.12(2)) and erasure (s.12(3)); erasure unless retention is necessary for the specified purpose or legal compliance.

**s.13 grievance redressal.** Readily available means of grievance redressal; response within the prescribed period; the person must exhaust this before approaching the Board. Rule 14(3): publish the period, not exceeding 90 days.

**s.14 nomination.** Right to nominate another individual to exercise rights on death or incapacity (incapacity = unsoundness of mind or infirmity of body). Rule 14(4): nomination in accordance with terms of service and the means the Fiduciary provides.

**Exemptions that may matter to a small app.**
- s.17(3): Government MAY notify classes of Data Fiduciaries, including startups, to whom s.5, s.8(3), s.8(7), s.10 and s.11 do not apply. Startup means a private limited company, partnership firm or LLP recognised as such under the notified process. I found NO notification actually granting such an exemption (not found in the official notifications listing at https://dpdpr.in/learn/basics/official-dpdp-notifications/, a secondary site; UNVERIFIED against the Gazette). Even if granted, it would not touch s.8(5) security, s.8(6) breach, s.9 children, s.12, s.13.
- s.17(1) exemptions (legal claims, regulatory functions etc.) do not fit TripMate.
- Penalty ceilings (Schedule; per PIB): up to INR 250 crore for failure on reasonable security safeguards; up to INR 200 crore for failure to notify breach and for children's obligations; up to INR 50 crore for other violations. Source: PIB link above.
- Significant Data Fiduciary (s.10, Rule 13) obligations apply only if notified by Government; a small app is unlikely to be notified (ANALYSIS).

### 2. DPDP Rules, 2025

- Notified as G.S.R. 846(E) dated 13 Nov 2025 (PIB describes notification as 13 or 14 Nov in different releases; the Gazette itself is dated 13 Nov and stamped 14 Nov). Gazette: https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf. PIB explainer: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- Corrigendum G.S.R. 892(E), 10 Dec 2025: typographic fixes only (including "of this Gazette" read as "in the Official Gazette" in r.1, and schedule list "(a) to (g)"). Source URL listed above. It does not alter commencement periods.

**Commencement (Rule 1), verbatim substance:**
- Rules 1, 2 and 17 to 21: in force on publication in the Gazette (13 Nov 2025). IN FORCE NOW.
- Rule 4 (Consent Manager): one year after publication (about 13 Nov 2026). IN FORCE NOW (passed).
- Rules 3, 5 to 16, 22 and 23: eighteen months after publication (about 13 May 2027). SCHEDULED, NOT YET IN FORCE.

**Amendments/shortening of timeline.** Press and law-firm commentary reported that MeitY proposed in early 2026 to shorten the 18-month period to 12 months (or less for some classes). I found NO Gazette instrument amending Rule 1 or G.S.R. 843(E). The official-listing check (secondary site https://dpdpr.in/learn/basics/official-dpdp-notifications/) lists only: G.S.R. 843(E), 844(E) (Board established), 846(E) (Rules), 892(E) (corrigendum), and S.O. 5458(E) (RoD order). Conclusion: as of today the 18-month date stands; I could not search the Gazette portal directly, so a negative result is not conclusive. VERIFY on egazette.gov.in and meity.gov.in before relying on it. The Rules 18-month start is therefore UNVERIFIED as final if a late amendment exists.

**Rule 3 (notice).** See topic 1. Scheduled May 2027.

**Rule 4 (Consent Manager).** In force now; Consent Managers must be Indian companies with net worth not less than INR 2 crore and must register with the Board (Schedule One). Not relevant to TripMate unless it chooses to integrate one; using a Consent Manager is optional (Act s.6(7)).

**Rule 6 (security), scheduled May 2027, minimum measures:** (a) encryption, obfuscation, masking or virtual tokens; (b) access control to computer resources of Fiduciary and processors; (c) logs, monitoring and review for detecting unauthorised access; (d) continuity measures such as backups; (e) retain such logs and personal data for one year for detection/investigation/remediation unless other law requires longer; (f) security provisions in processor contracts; (g) technical and organisational measures for effective observance.

**Rule 7 (breach), scheduled May 2027.**
- To each affected person, without delay, via user account or registered contact: description (nature, extent, timing), consequences, mitigation measures, safety measures the person can take, business contact for queries.
- To the Board: without delay a description (nature, extent, timing, location, likely impact); within 72 hours (or longer if the Board allows on written request) detailed information, broad facts and causes, mitigation, findings on the cause, remedial measures, report of intimations to individuals.

**Rule 8 (retention/erasure).**
- r.8(1)-(2) and Third Schedule: erase after a fixed idle period only for named classes: e-commerce entities with at least 2 crore registered users, online gaming intermediaries with at least 50 lakh registered users, and social media intermediaries with at least 2 crore registered users (three years from last approach/exercise of rights; 48 hours' advance warning to the person). Class thresholds taken from the Third Schedule text; I read only the first rows closely. ANALYSIS: TripMate is almost certainly below these thresholds, so the 3-year idle-erase rule is unlikely to apply, but s.8(7) erasure still applies.
- r.8(3): ALL Data Fiduciaries must retain personal data, associated traffic data and other logs of processing for a minimum of one year from the date of processing for Seventh Schedule purposes, then erase unless other law requires longer. This interacts with account deletion: some logs may need to persist one year after deletion; tell users in the privacy policy (also needed for Apple/Google).

**Rule 9 (contact).** Prominently publish on website/app, and in every response to a rights request, business contact of the DPO or a person who can answer questions.

**Rule 10 (verifiable parental consent).** Adopt technical and organisational measures to ensure verifiable parental consent before processing a child's personal data, with due diligence that the person is an identifiable adult (18+), via reliable identity/age details already held, or details voluntarily provided directly or via a virtual token issued by an authorised entity (including DigiLocker). Rule 11 covers persons with a disability who have a lawful guardian. Rule 12 and Fourth Schedule give exemptions (e.g. clinical establishments, educational institutions for educational activities and safety, crèches, transport for children, and listed purposes). Fourth Schedule Part B lists purposes such as exercise of State power, subsidies, real-time location for safety, and limited account-creation for email (I read the Part B headings only partially; UNVERIFIED in detail). None obviously fits a trip-expense app (ANALYSIS).

**Rule 14 (rights, grievance, nomination), scheduled May 2027.** Publish on website/app the means to request exercising rights and the identifier needed; grievance redressal system with a response period not exceeding 90 days with appropriate technical and organisational measures; nomination in accordance with terms of service. PIB summary states requests must be addressed within ninety days (see PIB link).

**Rule 15 (cross-border).** Transfers outside India permitted subject to requirements the Government may specify by general or special order. I found no such order (UNVERIFIED completeness). Supabase region for TripMate is unspecified; record it.

**Rule 13.** Significant Data Fiduciary obligations (audit, DPIA, algorithmic checks, possible data localisation) apply only to notified entities.

### 3. Apple and Google store requirements

#### 3.1 Apple App Store

Sources: App Review Guidelines https://developer.apple.com/appstore/resources/approval/guidelines.html ; account deletion page https://developer.apple.com/support/offering-account-deletion-in-your-app ; app privacy details https://developer.apple.com/app-store/app-privacy-details/ . The pages show no effective-date table for these rules (the deletion requirement was announced for 30 June 2022 per Apple News https://developer.apple.com/news?id=12m75xbj , listed in search results; not fetched in full). Treat all three as in force now.

**Account deletion (5.1.1(v)).**
- "If your app supports account creation, you must also offer account deletion within the app." Initiation must be in-app, typically in account settings; the option should delete the entire account record with associated personal data; deactivation alone is insufficient; applies to auto-generated guest accounts too; available to everyone regardless of location.
- If a website step is needed to finish, link directly to that page. Non-regulated apps should not require phone calls, emails, chat flows.
- Deletion need not be instant if the user is told the timeline and when it completes.
- If legally required to retain some data, tell users what will and will not be retained. User-generated content shared with others must also be deleted.
- Sign in with Apple: use the Sign in with Apple REST API to revoke user tokens on deletion.

ANALYSIS: Rule 8(3) one-year log retention (May 2027) and Apple's "tell users what will be retained" language need to be reconciled in the privacy policy; TripMate's shared trip data (expenses referencing a deleted person) needs a documented policy (anonymise vs delete); UNVERIFIED how Apple reviewers treat anonymisation for shared records.

**Third-party login (4.8).** Apps using a third-party or social login (Google Sign-In named explicitly) to set up or authenticate the user's primary account must also offer an equivalent login that (1) limits data collection to name and email, (2) lets users keep email private, (3) does not collect app interactions for advertising without consent. Sign in with Apple satisfies this in practice (Apple's own wording lists features, not the product name; I did not find the text naming Sign in with Apple in the portion fetched, so state this as UNVERIFIED wording, but it is the widely used compliant option). Exceptions: app exclusively uses its own account system, or specified enterprise/education/government/third-party-client cases. If TripMate offers only email/password or phone OTP of its own, 4.8 does not apply.

**Related 5.1.1.** (i) Privacy policy link in App Store Connect metadata and in-app, stating data collected, uses, third-party sharing equal protection, retention/deletion policy and how to revoke consent/request deletion. (v) Apps may not require personal info beyond what is directly relevant; if core functionality is not tied to a social network, access must be provided without it or via another mechanism.

**Privacy nutrition labels (App Privacy Details).** Required to submit new apps and updates: declare all data you and third-party partners (SDKs, analytics) collect, by type, purpose and whether linked to identity; declare tracking; privacy policy URL is required; keep accurate and updated (answers can be updated without a new build).

**Children (5.1.4).** Apps that collect personal info from a minor must include a privacy policy and comply with children's privacy law. Apps not in the Kids Category may not use terms implying children are the main audience. TripMate should avoid kid-oriented metadata.

#### 3.2 Google Play

Sources: account deletion https://support.google.com/googleplay/android-developer/answer/13327111 ; Data safety https://support.google.com/googleplay/android-developer/answer/10787469 ; target API https://support.google.com/googleplay/android-developer/answer/11926878 ; Families https://support.google.com/googleplay/android-developer/answer/9893335 .

**Account deletion.** Apps that let users create accounts must (1) provide an in-app path to delete accounts and associated data, and (2) provide a web link resource where users can request account deletion; the web page must load, be relevant, reference the app/developer name as on Google Play, and make the pathway easy to find. Declare in the Data safety form and enter the URL. If some data is retained for security, fraud prevention or legal reasons, tell users in the privacy policy. Dates: announced April 2023; form questions due 7 Dec 2023, extension to 31 May 2024; non-compliant apps face enforcement after 31 May 2024. In force now. Practical note: the web page and Data safety entry also serve the Play requirement independent of Apple.

**Data safety form.** All published apps (not internal-test-only) must complete it, even with no data collection, and provide a privacy policy link. Must reflect all SDKs, versions and regions; inaccurate declarations can lead to blocked updates or removal. Asks whether users can request deletion of data (a deletion badge is available where data is deleted/anonymised within 90 days of collection).

**Target API level (new apps and updates).** New apps and updates must target Android 16 (API 36) or higher from 31 Aug 2026; extension available to 1 Nov 2026 (now passed). API 35 had been required from 31 Aug 2025. Existing apps must target API 35 by 31 Aug 2026 to remain discoverable on newer devices. Source: https://support.google.com/googleplay/android-developer/answer/11926878 . Expo SDK compatibility with API 36 is not researched here (check Expo docs).

**Families policy.** Applies if children are part of the target audience. Mixed-audience apps need a neutral age screen and certified ad SDKs; child-only apps must not transmit advertising ID etc. ANALYSIS: an adults-only expense app that does not target children is outside this policy, but its Play target-audience answers must be accurate; do not select under-13/child audiences.

### 4. Does adults-only accounts with children as guest entries need verifiable parental consent under s.9? (ANALYSIS, not legal advice)

Facts from the law:
- s.9(1) requires verifiable parental consent "before processing any personal data of a child". "Child" is anyone under 18 (s.2(f)). The obligation attaches to the Data Fiduciary, not only to account creation. Scheduled May 2027.
- Rule 10 is written around a child account holder (illustrations all concern a child's user account) but the operative text speaks of processing "any personal data of a child".
- The Act's personal/domestic exemption (s.3(c)(i)) protects an individual doing the processing for personal/domestic purposes, not the platform.

Reading A (stricter): if TripMate stores a child's name (and any associated amounts, share allocations), that is personal data of an identifiable child, TripMate decides purposes and means as Data Fiduciary, so s.9(1) technically applies and a verifiable parental consent mechanism is needed, with the "parent" being the adult account holder who entered the name. Rule 10's verification (adult identity/age via reliable details or a DigiLocker-type token) would be heavy for a small app.

Reading B (narrower): a name typed as a label by an adult user, kept for the user's own household record, with no profile, contact details, tracking or messaging to the child, is processing by the adult for a personal/domestic purpose, and TripMate is a mere tool/processor for that. The text of s.3(c)(i) supports this only if TripMate is treated as not itself determining the purpose; UNVERIFIED, no official guidance or Board decision found.

Mitigations that reduce exposure under either reading (design suggestions, ANALYSIS):
1. Do not collect child accounts; enforce 18+ at signup (an age attestation; note Rule 10 due diligence is about verifying a parent when a child is identified, not a duty to verify every adult's age, but UNVERIFIED).
2. Guest entries for children limited to a free-text display label (allow "Ananya's son" or initials) with a clear UI hint not to enter full names, no DOB, photo, contact details, location or school.
3. Never run analytics/advertising/behavioural profiling on guest entries (s.9(3)); no ads; check SDK data flows.
4. Terms: the account holder confirms they are the parent/guardian or have the guardian's authority for any minor's name entered; this is an assurance, not "verifiable consent" under Rule 10, so it likely does not by itself satisfy Reading A.
5. Include guest entries in deletion/export flows and the data-subject rights process (a parent should be able to ask for erasure).
6. Document the reasoning (data minimisation) and have counsel decide before May 2027.

Probable conclusion (ANALYSIS only): there is a credible argument that a minimised, label-only, non-tracking children's guest entry carries low risk, but I cannot verify that it is exempt; a lawyer should confirm. I am not stating that TripMate is or is not compliant.

---

## (c) Open questions for a lawyer

1. Is TripMate the Data Fiduciary (not merely a tool) for names of third parties and children entered by an adult user? Does s.3(c)(i) personal/domestic use shield any part of this?
2. Does s.9(1) apply to a child's name entered as a guest label by an adult, and if yes is a parent-attestation in terms of use enough, or is Rule 10 verification (identity/age token) required? Is a label like "Rohan's daughter" personal data of a child at all?
3. Does Rule 12 / Fourth Schedule Part B offer any exemption for such a use, given the account-creation-related entries? (I read Part B only partially.)
4. Is the 18-month commencement (about 13 May 2027, exact day) still current, or has a Gazette amendment shortened it? Confirm on egazette.gov.in because I could not query the Gazette search.
5. Is TripMate (private limited company/LLP/partnership?) eligible for any s.17(3) startup exemption, and has one actually been notified?
6. Lawful basis mix: consent vs s.7(a) voluntarily-provided "legitimate use" for data users give to operate the service; how to treat other members' data a user adds.
7. Supabase region: cross-border transfer (s.16, Rule 15) exposure; any need to host in India; processor contract terms (s.8(2), Rule 6(1)(f)).
8. Reconcile Rule 8(3) one-year log retention with Apple/Google "delete the entire account and associated data" and with shared trip ledgers where a deleted member appears in other members' records (anonymise vs delete).
9. Breach runbook: who is the Board contact; does a lost/stolen device or a misdirected share link count as a personal data breach?
10. Do the Fourth Schedule exemption and Rule 10 identity-verification expectations require a government/DigiLocker token flow for any future under-18 accounts?
11. Is a grievance officer/DPO required or optional for a small fiduciary (Rule 9 says DPO "if applicable"; only Significant Data Fiduciaries must appoint one)?
12. Notice language: which Eighth Schedule languages must be offered for the notice and consent request (s.5(3), s.6(3))?

---

## Source index

- DPDP Act text: https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf
- G.S.R. 843(E): https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf
- G.S.R. 846(E) Rules: https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf
- G.S.R. 892(E) corrigendum: https://www.meity.gov.in/static/uploads/2025/12/3c7ebbae0e5456f493f486e6845df86b.pdf
- S.O. 5458(E) RoD Order 2026: https://www.meity.gov.in/static/uploads/2026/10/daf495a7b5798a3dfa72a944b51fc176.pdf
- PIB explainer: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- Apple guidelines: https://developer.apple.com/appstore/resources/approval/guidelines.html
- Apple account deletion: https://developer.apple.com/support/offering-account-deletion-in-your-app
- Apple app privacy details: https://developer.apple.com/app-store/app-privacy-details/
- Google account deletion: https://support.google.com/googleplay/android-developer/answer/13327111
- Google Data safety: https://support.google.com/googleplay/android-developer/answer/10787469
- Google target API: https://support.google.com/googleplay/android-developer/answer/11926878
- Google Families: https://support.google.com/googleplay/android-developer/answer/9893335 (search result summary only)
- Secondary (not official, used only to cross-check the notification list): https://dpdpr.in/learn/basics/official-dpdp-notifications/
