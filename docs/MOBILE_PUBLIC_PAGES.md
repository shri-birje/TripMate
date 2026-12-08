# Public information pages on a phone

Pages: Help Center, About, Privacy Policy, Terms, Photo credits (the Contact page is an unlinked draft; `/info/contact` redirects to About). There is ONE page design (`apps/app/src/app/info/[page].tsx`): brand bar, readable column, no theme switch; it follows the saved or device appearance.

## How a link is opened (`apps/app/src/lib/publicSite.ts`)
- Web: real link, new tab. Site = `EXPO_PUBLIC_SITE_URL` if set, else the page's own origin.
- Android / iOS: if `EXPO_PUBLIC_SITE_URL` is set and is not localhost / loopback / `10.0.2.2`, the phone's browser opens `<site>/info/<page>`. Otherwise the SAME page opens INSIDE the app (documented fallback). A phone on the same Wi-Fi can reach a LAN address such as `http://192.168.x.x:8082`.

## Why a phone can still show old behaviour
EXPO_PUBLIC_* variables and all JS are baked into the bundle that Metro serves. A phone running a cached or older bundle shows the old screens, and without `EXPO_PUBLIC_SITE_URL` in the bundle every link opens in the app by design.

## Steps (dev environment, same Wi-Fi, nothing exposed publicly)
1. Find the computer's LAN address: `ipconfig` (Windows), the "IPv4 Address" of the Wi-Fi adapter.
2. Serve the website on the LAN on its own port. From `apps/app`: `npx expo start --web --port 8082 --host lan` (a second Metro instance; Windows Firewall may ask to allow Node on Private networks: allow it). Open `http://<LAN-IP>:8082/info/about` in the phone browser to check it loads.
3. In `apps/app/.env` add `EXPO_PUBLIC_SITE_URL=http://<LAN-IP>:8082` (no trailing path).
4. Stop the Metro that serves the phone app and restart it with a cleared cache: `cd apps/app && npx expo start -c --lan`. (Changing `.env` needs this restart; a plain reload keeps the old values.)
5. On the phone fully close the app (swipe it away in Expo Go / the dev client) and reopen it, then scan the QR code or reopen the project. Shake > Reload also works after step 4.
6. Tap Help Center / About in Settings, or About in the landing menu: the phone browser should open `http://<LAN-IP>:8082/info/...`.

Phone and computer must be on the same Wi-Fi (guest networks often isolate devices). The API address (`EXPO_PUBLIC_API_BASE_URL`) must also be the LAN address for a real phone.

## What needs what
| Change | Needed |
| --- | --- |
| Screens, components, publicSite.ts logic | Reload / fresh bundle (restart Metro with `-c` if the phone still shows the old screen) |
| `.env` (EXPO_PUBLIC_SITE_URL) | Metro restart with `-c`, then reload |
| `app.json` / native config / new native package | Native rebuild (not needed for this work) |

## Verification status
Verified: unit tests of the open/fallback decision, and the pages in a desktop browser plus an emulated 390px viewport (emulation, not a device). NOT verified: opening the phone browser from a physical phone; that needs the steps above on a real device.
