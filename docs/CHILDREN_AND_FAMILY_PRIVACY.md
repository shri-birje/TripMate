# Children and family-trip privacy (proposal for review)

Status: PROPOSAL, 2026-12-02. Analysis, not legal advice. Background and sources: `DPDP_AND_STORE_REQUIREMENTS.md` (topic 4).

## 1. Two separate questions

1. **Can a child hold a TripMate account?** (a policy we control)
2. **Can an adult type a child's name on a family trip?** (a privacy question that exists even if the answer to 1 is "no")

An adults-only signup rule answers 1 only. It does **not** make question 2 go away.

## 2. Proposed age policy for accounts

- Accounts are for people **18 and over**. Signup and the first-session legal gate (migration #18) require an explicit "I am 18 or older" confirmation, recorded with a timestamp (`legal_acceptances`, kind `adult`).
- TripMate collects **no date of birth, no identity document and no other age evidence**. A self-declaration is proportionate for a cost-splitting tool and avoids collecting more data about children (or adults) than needed.
- If a child is found to hold an account, the support route is deletion (see `ACCOUNT_DELETION_ARCHITECTURE.md`); no parental-consent flow is built because no child account is intended.
- This is the owner's stated starting point; it is a product decision to confirm (D-C1).

## 3. Children as guest participants

What happens today: an adult on a family trip can add a person "by name" (a guest, no account). The guest has only a display name, appears in splits and balances, and has no login. A child's first name entered this way is the **only** child-related data TripMate holds.

Assessment:
- **Strict reading** (DPDP Act s.9): a child's name is personal data of a child, so verifiable parental consent applies. The adult recording it **is** typically the parent or guardian, but TripMate would have to *verify* that, which is intrusive and disproportionate here.
- **Narrow reading** (s.3(c)(i)): a person noting a family member's name for personal or domestic purposes is outside the Act. TripMate, however, hosts that record, so the exemption protects the user, not necessarily TripMate. No official guidance settles this (see the lawyer questions in the research file).

Proposed mitigations that do not need parental-consent machinery, regardless of which reading applies:
1. **Name only.** The "Add a friend" field accepts a display name and nothing else; the helper text and the privacy notice tell adults to enter a first name or nickname, not a full name, and never other details. (Helper text exists; privacy notice draft says it.)
2. **No profiling.** No analytics or advertising of any kind is attached to guest records (none exists; s.9(3) forbids tracking and behavioural monitoring of children).
3. **No child-specific fields:** no age, birth date, school, photo, location or contact details for guests. Guests cannot have profile photos (photos belong to accounts).
4. **Include guests in rights:** a guest is erasable by the trip owner (rename/remove exist today); account deletion preserves shared financial history but the owner can rename a guest to a nickname at any time. The deletion plan treats a deleted owner's guest-only trip explicitly (D4).
5. **Say it plainly** in the Terms: the adult adding another person, including a child, confirms they are entitled to do so (a parent, guardian or the person themselves).
6. **Lawyer sign-off** before launch on whether guest first names require anything more (D-C2).

## 4. What is *not* proposed

- No age-verification vendor, ID upload or birth-date prompt.
- No separate child accounts or "family accounts" in this release.
- No parental-consent mechanism until a lawyer says one is genuinely required for guest names.

## 5. Decisions for the owner

- **D-C1** Confirm 18+, self-declared.
- **D-C2** Commission a legal opinion on guest first names under s.9 before public launch.
- **D-C3** Confirm the wording in the Terms (point 5 above).
