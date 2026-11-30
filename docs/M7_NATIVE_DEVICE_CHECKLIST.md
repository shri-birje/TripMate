# M7 native device checklist (corrected)

Status: **prepared, NOT performed.** Browser simulations do not count as native results. Record **PASS, FAIL or NOT RUN** for every row. A device you don't have is **NOT RUN**, never PASS.

| Device | OS version | App build | Date |
|---|---|---|---|
| Android device (if available) | | | |
| iPhone (if available) | | | |

Record Android and iOS results in separate columns. A test that only happened on one platform is not evidence for the other.

## Part 1: repayments on the phone (Android and iOS)
| # | Step | Android | iOS |
|---|---|---|---|
| 1 | Balances shows "Record a payment", "Payments to confirm" and "Payment history" in that order, with no sideways scrolling. | | |
| 2 | "Record repayment" from a suggestion pre-fills the receiver and amount. The amount box accepts digits only. | | |
| 3 | The note stops at 200 characters. | | |
| 4 | After saving, the notice says the payment is pending. | | |
| 5 | Confirm receipt (as the person who was paid): the dialog asks first; Cancel leaves the payment untouched. | | |
| 6 | Reject with a reason, and cancel a pending payment as the payer. | | |
| 7 | Payment history cards wrap cleanly; status words are visible (not only colour). | | |
| 8 | Correction: request, agree, decline, withdraw. The dialogs read correctly. | | |
| 9 | Reminder and override panels show dates in local time. | | |

## Part 2: themes
| # | Step | Android | iOS |
|---|---|---|---|
| 10 | Every repayment screen in Light: text readable, status colours distinct. | | |
| 11 | Every repayment screen in Dark: text readable, no bright flashes between screens. | | |

## Part 3: bottom navigation
These screens **hide** the bottom bar by design (full-screen forms). Check that it stays hidden.
| # | Screen | Android | iOS |
|---|---|---|---|
| 12 | Record repayment form (`repayments/new`) | bar hidden | bar hidden |
| 13 | Expense add or edit forms | bar hidden | bar hidden |

These screens **show** the bar. Check that it is visible and the right item is highlighted.
| # | Screen | Android | iOS |
|---|---|---|---|
| 14 | Balances tab (and returning to it from a payment) | bar visible, Home highlighted | bar visible, Home highlighted |
| 15 | Payment detail screen | bar visible | bar visible |

## Part 4: keyboard, focus and flicker
The bar is hidden on the record form, so keyboard tests are run only on screens where the bar is **visible**, plus one check that the record form never shows the bar above the keyboard.

| # | Step | Android | iOS |
|---|---|---|---|
| 16 | **Search**: tap the search field. Bar hides; keyboard opens; typing works. | | |
| 17 | Tap outside the field or the keyboard's own Done: the keyboard closes and the bar returns. | | |
| 18 | **Search**: Android back button while the keyboard is open. Keyboard closes, bar returns, typed text is kept. (Android only.) | | |
| 19 | **Search**: switch focus between two fields without closing the keyboard. Bar stays hidden; no flicker. | n/a | |
| 20 | **Record repayment form**: focus the amount and note fields. The bar must never appear above the keyboard. Note any visible frame where it does. | | |
| 21 | Hardware keyboard connected (Android or iOS): focus a field; the bar hides, and returns when the field loses focus. | | |

Record for rows 16 to 21: whether any frame showed the bar above the keyboard, and roughly how long.

## Part 5: sign-off
- Android: PASS / FAIL / NOT RUN (list any failing row numbers): ____________
- iOS: PASS / FAIL / NOT RUN (list any failing row numbers): ____________
- Notes: ____________

Native flicker is **not** claimed as fixed until rows 16 to 21 are PASS on real hardware.

## Results recorded so far
- **Android (real phone, user-reported):** the repayment card overflows are fixed and repayments work. **Still to re-check:** the finance tabs are one swipeable line with the selected tab kept in view; the repayment filters (Pending, Confirmed, Rejected, Cancelled) are one swipeable line with the chosen one in view and no clipping; the Home filters All, Completed, Ongoing, Upcoming (All first) on one line; the compact Repayments screen at your usual and a large font size; Light and Dark.
- **iOS: NOT RUN (unavailable or deferred).** Never to be recorded as passed without a real iOS device; required before an iOS release.

- **Update 2026-12-02:** Android re-check of the single-line navigation, filters, All filter and compact Repayments screen **PASSED** (user-reported, Light and Dark). iOS: **NOT RUN, deferred until release readiness.**
