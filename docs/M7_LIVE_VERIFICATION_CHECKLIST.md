# M7 live verification checklist (corrected, Checkpoint 6)


> **Update (UI refinement round):** repayments now live in their own **Repayments** tab (Expenses | Balances | Repayments | Insights). Wherever a step below says "Balances" for recording, confirming, history or corrections, use the Repayments tab; the Balances tab shows the balances and suggestions and keeps a Record repayment shortcut. The repayment list has Pending | Confirmed | Rejected | Cancelled filters, so a finished payment is under Confirmed, Rejected or Cancelled, not Pending.

Status: **stages 1 to 6 below were performed by the owner (user-reported PASS); everything else is NOT performed.** Mark every step PASS / FAIL / NOT RUN. Nothing counts as passed until you mark it. Use only a disposable trip. Never use a personal trip.

## Accounts
| Name | Use an email you control | Role on the test trip |
|---|---|---|
| **Test A** | testa@your-domain | Trip creator, **admin** |
| **Test B** | testb@your-domain | member |
| **Test C** | testc@your-domain | member; becomes **admin** only for scenario 2 |
| **Test G** | no account; a guest named "Test G" added by Test A | guest (scenario 2 only) |

Every step names three things: **Signed in as** (the account), **Sender** (the person who paid), **Receiver** (the person who was paid).
Money is in rupees. Nets: positive = is owed, negative = owes. All nets in a trip sum to ₹0.00.
Each scenario uses a **new trip** named `ZZ Test M7 - <scenario>`. Do not reuse a trip between scenarios.

---

## Scenario 1: lifecycle, with exact numbers
New trip. Test A creates a trip, invites Test B and Test C (both members).

| Step | Signed in as | Sender → Receiver | Action | Expected result |
|---|---|---|---|---|
| 1.1 | Test A | — | Expense "Dinner", ₹1,200, paid by Test A, shared equally by A, B and C | Each share ₹400.00. |
| 1.2 | Test A | — | Open Balances | **Nets: A +800.00, B −400.00, C −400.00.** Suggestions: B pays A ₹400.00; C pays A ₹400.00. |
| 1.3 | Test B | B → A | Record ₹400 from the suggestion | Pending. |
| 1.4 | Test A | — | Open Balances | **Nets unchanged (A +800, B −400, C −400).** Beside the suggestion: "Separate: ₹400.00 in recorded repayments awaiting confirmation…". Badge 1. |
| 1.5 | Test B | — | Open Record repayment | Preview: **at most ₹0.00**. Saving anyway is refused ("the most that can be recorded right now is ₹0.00"). |
| 1.6 | Test A | B → A | Open the pending payment; **Confirm receipt** (dialog asks first) | Confirmed. **Nets: A +400.00, B 0.00, C −400.00.** Badge 0. Suggestion now: C pays A ₹400.00. |
| 1.7 | Test C | C → A | Record ₹100 | Pending. Nets unchanged. |
| 1.8 | Test A | C → A | **Reject** the ₹100 | Rejected. Nets unchanged. Preview for C again shows ₹400.00. |
| 1.9 | Test C | C → A | Record ₹400, then **Cancel** it yourself | Cancelled. Nets unchanged. |
| 1.10 | Test C | C → A | Record ₹400 | Accepted (preview showed ₹400.00). |
| 1.11 | Test A | C → A | **Confirm receipt** | Confirmed. **Nets: A 0.00, B 0.00, C 0.00.** No suggestions. |
| 1.12 | Test A | — | Open Insights | Total ₹1,200.00, 1 expense. Repayments are not spending. |
| 1.13 | Test A | B → A (the 1.6 payment) | Request a correction: "Test correction" | "Correction requested". It still counts. **Nets unchanged: A 0.00, B 0.00, C 0.00.** |
| 1.14 | Test B | B → A | **Agree** to the correction | Corrected. The 1.6 payment stops counting. **Nets: A +400.00, B −400.00, C 0.00.** The original stays listed as Confirmed, with the "no longer counts" note. |
| 1.15 | Test C | C → A (the 1.11 payment) | Request a correction | "Correction requested". Still counts. Nets unchanged (A +400, B −400, C 0). |
| 1.16 | Test A | C → A | **Decline** the correction | Declined. Payment still counts. **Nets unchanged: A +400.00, B −400.00, C 0.00.** |

Nets table for checking: 1.2 (+800, −400, −400) · 1.6 (+400, 0, −400) · 1.11 (0, 0, 0) · 1.14 (+400, −400, 0) · 1.16 (+400, −400, 0).

---

## Scenario 2: guest proxies (R1 to R3), with a second admin
New trip. Test A (admin), Test B (member), Test C (**promote to admin**), guest Test G.

Start: E1 "Hotel", ₹1,200, paid by Test B, shared equally by A, B and Test G (₹400 each). **Nets: A −400, B +800, G −400, C 0.**

| Step | Signed in as | Sender → Receiver | Action | Expected result |
|---|---|---|---|---|
| 2.1 | Test A (admin) | Test G → Test B | Record ₹400, choosing **Test G** as payer (you record for a guest) | Pending. Recorded by Test A, for Test G. Receiver is Test B. Nets unchanged. |
| 2.2 | Test A | same | Open the payment | **No Confirm for Test A** (Test A recorded it, so Test A cannot also decide it). Only Test B is offered Confirm. |
| 2.3 | Test B | same | **Confirm receipt** | Confirmed. **Nets: A −400, B +400, G 0.** The history names Test B as the one who confirmed. |
| E2 | Test C | Test B (sender) → Test C (receiver) | Add expense "Taxi", ₹1,200, paid by Test C, shared by **Test B only** | **Nets: A −400, B −800, C +1,200, G 0.** Test B now owes ₹800: an ordinary member with an outstanding debt. |
| 2.4 | Test B (ordinary, owes ₹800) | — | Open Record repayment and look at "Who paid" | Only **Test B (you)** is offered. Test B cannot record for Test G. |
| E3 | Test C | Test G (sender) | Add expense "Boat", ₹1,200, paid by **Test G**, shared by **Test A and Test G** (₹600 each) | **Nets: A −1,000, B −800, C +1,200, G +600.** Sum ₹0.00. |
| 2.5 | Test A (admin) | Test A → Test G | Record ₹400 (you pay Test G personally) | Pending. Preview: at most ₹400. |
| 2.6 | Test A | same | Open the payment | No Confirm for Test A (the payer). |
| 2.7 | Test B | same | Open the payment | No Confirm for Test B (an ordinary member cannot decide for a guest). |
| 2.8 | Test C (second admin) | same | **Confirm** (offered: "You would be answering for Test G, who has no account.") | Confirmed. **Nets: A −600, B −800, C +1,200, G +200.** Sum ₹0.00. |
| 2.9 | Test A | — | Open the payment's history | Confirmation line names **Test C**, shown as done for **Test G**, who has no account. Actor and represented person are shown separately. |

Only the R1 to R3 proxy rules above are in this manual list. R4a and R4b (corrections on behalf of a guest) are covered by the database tests and browser scenario U.

---

## Scenario 3: leaving and removal (pending guard isolated from the balance guard)
New trip. Test A (admin), Test B, Test C (members).

| Step | Signed in as | Sender → Receiver | Action | Expected result |
|---|---|---|---|---|
| 3.1 | Test A | — | Expense "Groceries", ₹1,200, paid by A, shared equally by A, B and C | **Nets: A +800, B −400, C −400.** |
| 3.2 | Test B | B → A | Record ₹400 (pending) | Pending. Nets unchanged. |
| 3.3 | Test A | — | Edit "Groceries": ₹1,200, paid by A, shared equally by **A and C only** (₹600 each) | Saved. **Nets: A +600, B 0.00, C −600.** Sum ₹0.00. (If the database refuses this edit, record the message and mark FAIL.) |
| 3.4 | Test B | — | **Leave the trip** | **Refused with the pending-payment message** (not the balance message). Proves the pending guard works while B's net is zero. |
| 3.5 | Test A | B → A | Try to confirm B's pending ₹400 | Refused: the most that can be confirmed is ₹0.00. Stays pending. |
| 3.6 | Test B | B → A | **Cancel** the pending payment | Cancelled. Nets unchanged. |
| 3.7 | Test B | — | **Leave the trip** | **Allowed.** Test B's history stays visible to A and C, shown as "(left)". |
| 3.8 | Test A | — | Try to **remove Test C** | **Refused** with the outstanding-balance message (C owes ₹600). C stays. |

---

## Scenario 4: two-session concurrency (run by the script, not by hand)
Run each case on its **own new trip**, which must be empty. Each case builds the same starting state automatically: Test A paid ₹1,200 shared equally by A, B and C. Nets: **A +800, B −400, C −400.**

| Case | Starting state (added before the race) | Racing sessions and who is authorised | Expected |
|---|---|---|---|
| 4.1 Recording competes for capacity | none | Two windows of **Test B** (the sender), each recording ₹400 to A | Exactly one accepted; the other refused for capacity. |
| 4.2 Confirmation twice | Test B's ₹400 to A, pending | Two windows of **Test A** (the receiver) confirming it | Exactly one succeeds. Nets: A +400, B 0, C −400. |
| 4.3 Confirm versus cancel | Test C's ₹400 to A, pending | **Test A** (receiver) confirms; **Test C** (sender) cancels | Exactly one terminal state, matching the stored status. Sum ₹0.00. |
| 4.4 Capacity-changing edit versus confirmation | Test B's ₹400 to A, pending | **Test A** edits the expense to **exclude B** from the split, while **Test A** confirms B's pending payment | **Edit first:** confirmation refused (B owes nothing); payment stays pending; final A +600, B 0, C −600. **Confirm first:** confirmation applies; the edit is still a permitted change; final A +200, B +400, C −600. Either way: applied at most once, history matches, sum zero. |
| 4.5 Competing correction answers | Test B's ₹400 to A, confirmed; A has asked for a correction | Two windows of **Test B** (the counterparty): acknowledge and decline | Exactly one answer. If acknowledged: A +800, B −400, C −400. If declined: A +400, B 0, C −400. |

How to run each case: see `docs/M7_LIVE_RUN_INSTRUCTIONS.md`.

---

## Scenario 5: archived trip, with a payment made before archiving
New trip. Test A (admin), Test B (member).

| Step | Signed in as | Sender → Receiver | Action | Expected result |
|---|---|---|---|---|
| 5.1 | Test A | — | Expense "Dinner", ₹1,200, paid by A, shared equally by A and B (₹600 each) | Nets: A +600, B −600. |
| 5.2 | Test B | **B (sender) → A (receiver)** | Record ₹300 (pending) | Pending. |
| 5.3 | Test A | — | **Archive** the trip | Archived. |
| 5.4 | Test B | — | Open Record repayment | Not offered; the note says new payments can't be recorded. Trying the direct address shows the archived notice. |
| 5.5 | Test A | **B (sender) → A (receiver)** | **Confirm** the pending ₹300 (open items may still be resolved) | Confirmed. Nets: A +300, B −300. |
| 5.6 | Test B | — | Try to record ₹100 more | Refused: trip archived. |
| 5.7 | Test A | — | **Restore** the trip, then record ₹100 as Test B | Accepted (pending). |

---

## Quick checks at the end (optional, one screen each)
- Insights totals for the scenario 1 trip stay at ₹1,200.00 (repayments are never spending).
- Expenses tab day total for the scenario 1 trip stays ₹1,200.00.

## Recording results
Write PASS, FAIL (with a screenshot and the exact text) or NOT RUN for each numbered step. Send the list back and it will be recorded in `DEVELOPMENT_PROGRESS.md`.
