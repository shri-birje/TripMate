# Combined manual test checklist (website, real Supabase, physical Android)

Do this after migrations #27 to #30 are applied (`docs/M27_M30_MIGRATION_RUNBOOK.md`). Use two real accounts (A = trip admin, B = ordinary member) and one account C that is not on the trip. Write down anything unexpected exactly as shown. Nothing here needs a code change unless it fails.

## 0. Before you start
- [ ] Runbook steps 1 to 6 all gave the expected results (READY, no errors, ALL GOOD, counts unchanged).
- [ ] Android: the existing development APK is enough (checked: it contains the haptics, image-picker and image-manipulator modules). Start Metro on 8082 and open the app over Wi-Fi (see the Android phone Metro note); no rebuild.
- [ ] Website: hard-reload after the migrations.

## 1. Website (desktop, then a narrow window)
- [ ] Landing page: previews are the real screens (Trips, Trip, Plan, Expenses, Balances, Repayments, Insights, Budget), switchable, Light and Dark, no overflow.
- [ ] Sign in; Home shows the search bar (no overflow menu); Settings is on Profile, not in a menu.
- [ ] No pull-to-refresh or bounce behaviour on desktop.
- [ ] Trip Details: cover, then the info card with no overlap; tabs Overview, Members, Plan, About; reload keeps the tab (`?tab=`); browser Back works.
- [ ] Members tab: admins, members, guests, former members, add guest, join requests, claim links, general invite near the bottom.
- [ ] About tab: destination, dates, duration, description, budget, cover controls, Edit, Archive/Restore, Leave.

## 2. Trip covers (real Storage)
- [ ] A: Add cover photo, pick a large phone photo; the crop editor opens; nothing uploads until Done; Cancel uploads nothing.
- [ ] After Done: a short toast (about 2 s, no file size); the cover shows on Trip Details and on the Home card.
- [ ] B sees the cover; C (not a member) cannot open it. B has no cover controls.
- [ ] A replaces it; the old file disappears from the Storage dashboard (trip-covers); A removes it; the automatic cover returns and the file is deleted.
- [ ] Try a non-photo renamed to .jpg, a tiny image and an enormous image: each is refused with a plain sentence.
- [ ] Archive the trip: cover controls disappear for A; B and A still see the cover. Restore it.
- [ ] Existing trips with an old scenic cover keep it; trips without a cover keep the same automatic picture after reload.
- [ ] Remove B from the trip; B can no longer open the trip. (A signed link B already had can work for up to 1 hour: expected, see the security review.)
- [ ] Storage dashboard: the bucket is private; no stray files remain after the above (run the orphan listing query in the runbook).

## 3. Profile photo
- [ ] Add, adjust (drag, zoom), Done; circular preview, square result; toast "Profile photo updated." Remove it: toast "Photo removed."

## 4. Live updates (two devices or two browsers)
- [ ] A records an expense or repayment; B (on the Trip screen, foreground) sees it within about 30 seconds without touching anything.
- [ ] B in a hidden browser tab: no updates until the tab is shown, then it refreshes at once.
- [ ] Turn B's network off for a few minutes (nothing breaks, last data stays), then on: it recovers at once.
- [ ] Sign out on B and sign in as another account: no data from the first account appears.

## 5. Invitations (7-day links)
- [ ] A: Members, general link: no duration picker; the text reads "Anyone with this link can request to join your trip. The link is valid for 7 days."
- [ ] Copy the link; C opens it, requests to join; A approves or rejects. Revoke the link: C's pending request stays visible to A.
- [ ] A link created before the migration keeps working until its own expiry. A guest claim link still works once and shows once.

## 6. Repayments and guests
- [ ] Organizer-only trip with guests: the form says "You're managing this trip. You can record this repayment on behalf of your guests." and the repayment is confirmed straight away.
- [ ] Collaborative trip: independent confirmation still required; a blocked repayment shows "can't be confirmed yet" with only valid next steps and is never shown as confirmed.
- [ ] Guest to guest, registered to guest, and a trip with no eligible second admin behave as described on the repayment screen.

## 7. Physical Android
- [ ] Home: three-dot menu has Settings and Help; Profile has no duplicate Settings row.
- [ ] Pull-to-refresh on Home, Trip Details (each tab), Expenses, Balances, Repayments, Members, Insights, Archived, Itinerary, Packing, Tasks, Polls: indicator themed, scroll position and tab kept; with Wi-Fi off a short "Couldn't refresh" message and no crash.
- [ ] Elastic overscroll on short and long lists; works with long-press menus, haptics, the keyboard and the photo viewer; Android Back behaves normally.
- [ ] Crop editor: drag, pinch, the +/- buttons; profile (circle) and cover (wide); Cancel and Done.
- [ ] Reduced motion setting on: no animation problems.
- [ ] Destination search: Goa, Bengaluru, Mumbai, London, Manali in Create, Edit and Itinerary (city-level results; typing a specific venue by hand still works).
- [ ] Sign in with email, and with Google if configured; sign out.

## 7b. Physical Android: corrections of 2026-12-11 (none of these can be proven by the browser tests)
- [ ] **Speed:** open Home, a trip, Expenses and Insights; scrolling is smooth, no stutter after a minute of use; the phone does not warm up while the app sits on Home.
- [ ] **Crop (profile photo and trip cover):** pinch zooms about your fingers, two-finger drag moves, double tap zooms in and out, no gaps appear at the edges, no +/- buttons are shown, Cancel and Done work; what you saved looks exactly like the preview; Done never sticks (turn on airplane mode before Done: you get a message within about a minute and the old photo stays).
- [ ] **Photo viewer:** pinch, double tap and drag a zoomed picture.
- [ ] **Overscroll:** pull a short list down at the top and up at the bottom: the page stretches a little and springs back; nothing loads.
- [ ] **Pull to refresh:** on Home, pull down from the header, the spending summary or the tabs past the threshold: a spinner shows until the data is refreshed, then disappears; pulling from the trip list only stretches. Scrolling normally never refreshes. Filters and tabs stay as they were.
- [ ] **Long-press menu:** long-press a trip card: the menu's right edge lines up with the card's right edge; scrolling the list never opens it.
- [ ] **Cover edit icon:** as an administrator of an active trip, a small edit icon sits at the bottom-right of the cover; tapping the cover itself opens the viewer; Add / Change / Remove all work; a member, and an archived trip, show no icon.
- [ ] **Destination search:** Goa, Karnataka, Kerala, Maharashtra, Tamil Nadu, Delhi, Bengaluru, Belagavi, Mumbai, Manali, London, Paris, Dubai, Tokyo, Switzerland each show the right place first; Genoa does not appear for Goa; airplane mode still finds states and cities.
- [ ] **Rate limits (real Supabase):** creating trips quickly eventually shows "You're doing that a lot. Please wait a minute and try again." and nothing is created; an ordinary day of use never shows it.
- [ ] **Uploads:** after 20 photo uploads in an hour the next is refused with a plain message; a normal replacement works.

## 7c. Trip deletion (migration #30) and simultaneous sessions (real Supabase; these cannot be proved by the local tests)
- [ ] An empty trip: About > Delete trip shows "Delete \"<name>\"? This trip will be permanently removed.", Cancel is first, Delete trip is the only red thing; Cancel changes nothing; Delete returns to Home and the trip is gone from Home, Archived, Insights and My spending.
- [ ] A trip with expenses, a budget and plan items: the full warning (mentioning the plan), Delete stays disabled until the exact name is typed (case-sensitive), a double tap deletes once.
- [ ] A solo trip with a guest: refused while the guest still owes or is owed; deleted once settled (the settled repayment history goes with it).
- [ ] Refused with a plain reason, offering **Archive trip instead**: a trip that ever had a second registered person (also after they left), a trip with a pending repayment, correction or join request. An archived trip says to restore it first. An ordinary member sees no Delete trip.
- [ ] Opening a deleted trip's link shows "trip unavailable". Another trip, its cover and your profile photo are untouched.
- [ ] Cover photo: delete a trip that has a custom cover; in Storage (trip-covers) its file disappears within a minute; turn airplane mode on just before confirming, then back on and open Home: the file is removed then.
- [ ] Rate limit: deleting 21 throwaway trips within an hour refuses the 21st with the "wait a minute" message.
- [ ] **Two sessions (two browsers):** (a) A holds a trip open and adds an expense / creates an invitation while B presses Delete: each outcome is consistent (the delete is refused with the right reason, or A is told the trip no longer exists; never a half-deleted trip). (b) A uploads a cover while B deletes: no stray file remains after Home is opened again. (c) Press Delete twice in two tabs: one succeeds, the other shows the trip as gone.
- [ ] Delete a trip that had a completed **override reversal** (two administrators; proposer/decider columns): it must delete cleanly (the only foreign-key case no local test exercises).
- [ ] Supabase dashboard > Storage > trip-covers: after the above, no unexplained leftover files.

## 8. Wrap-up
- [ ] Note any failures with the screen, account and exact text. After fixes we approve the commits, push and deploy.
