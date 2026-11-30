# How to run the M7 live verification (Windows PowerShell)

Nothing here has been run. Passwords are typed into the terminal at a hidden prompt and are kept only in this PowerShell window. They are never sent to me, never written to a file, and never printed by the script.

## Before you start
- Test accounts A, B and C exist, and you can sign in to each one.
- You have the publishable key and project URL in `apps\app\.env` (the file is git-ignored and must stay that way).
- Node.js and npm are installed, and you are in the project folder.

## 1. Start the app (only if you want to use the browser for the manual checklist)
```powershell
cd E:\TripMate
npm run app:web
```
Open the address the terminal shows (normally http://localhost:8081). Leave this window running.

## 2. Open a new PowerShell window for the checks
```powershell
cd E:\TripMate
```

## 3. Load the public project settings (no secrets)
This reads the URL and the publishable key from `apps\app\.env` into this window only. It prints nothing.
```powershell
$envFile = Get-Content apps\app\.env
$env:M7_SUPABASE_URL = (($envFile | Select-String '^EXPO_PUBLIC_SUPABASE_URL=').Line -split '=', 2)[1].Trim()
$env:M7_PUBLISHABLE_KEY = (($envFile | Select-String '^EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=').Line -split '=', 2)[1].Trim()
Remove-Variable envFile
```
If the publishable key starts with anything other than `sb_publishable_`, stop. The script will refuse it anyway.

## 4. Enter the trip and the account details (passwords hidden)
Trip IDs: open the trip in the app and copy the id from the address bar (`/trips/<id>`).

```powershell
$env:M7_TEST_TRIP_ID = Read-Host 'Trip id (from the address bar)'
$env:M7_A_EMAIL = Read-Host 'Test A email'
$p = Read-Host 'Test A password' -AsSecureString
$env:M7_A_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p))
Remove-Variable p
```
Repeat the same block for Test B (`M7_B_EMAIL`, `M7_B_PASSWORD`) and Test C (`M7_C_EMAIL`, `M7_C_PASSWORD`). Test C is needed only for race cases 1 to 5.

## 5. Read-only pagination check (writes nothing)
Trip needed: the **Scenario 1** trip, after its steps are finished. It must have at least three rows in each table so that page size 2 gives several requests.
```powershell
$env:M7_PAGE = '2'
npx tsx scripts/live-m7-verify.ts pagination
```
Read the PASS/FAIL list. Any row marked NOTE means that table had too few rows to be a multi-page test.

## 6. Opt-in race checks (WRITE to the test trip)
Each race needs its **own new, empty trip**: Test A as creator and admin, Test B and Test C as members. Put that trip's id in `M7_TEST_TRIP_ID` before each run. The script refuses a trip that already has expenses or repayments.

Turn on the write opt-in for this window only, and confirm the trip id a second time:
```powershell
$env:M7_LIVE_WRITES = 'yes'
$env:M7_CONFIRM_TRIP_ID = $env:M7_TEST_TRIP_ID
npx tsx scripts/live-m7-verify.ts race 1
```
Run one case at a time: `race 1`, then (with a new trip id) `race 2`, and so on up to `race 5`. Record the PASS/FAIL list for each.

To stop writes immediately, close this window or run:
```powershell
Remove-Item Env:M7_LIVE_WRITES
```

## 7. Clear the credentials when finished
```powershell
Remove-Item Env:M7_A_EMAIL, Env:M7_A_PASSWORD, Env:M7_B_EMAIL, Env:M7_B_PASSWORD, Env:M7_C_EMAIL, Env:M7_C_PASSWORD -ErrorAction SilentlyContinue
Remove-Item Env:M7_PUBLISHABLE_KEY, Env:M7_SUPABASE_URL, Env:M7_TEST_TRIP_ID, Env:M7_CONFIRM_TRIP_ID, Env:M7_LIVE_WRITES, Env:M7_PAGE -ErrorAction SilentlyContinue
```
Then close the window. Sign out of the browser if you used it. Nothing is stored on disk by the script.

## Which trip and which accounts each command needs
| Command | Trip | Accounts | Writes? |
|---|---|---|---|
| `pagination` | the scenario 1 trip, after its steps | A (required) | No |
| `race 1` to `race 5` | a NEW empty trip for each race | A, B and C (the script builds its starting state with all three) | Yes, to that trip only |

Which window does what: race 1 uses two windows of Test B. Race 2 uses two windows of Test A. Race 3 uses Test A (confirm) and Test C (cancel). Race 4 uses Test A. Race 5 uses Test A (asks for the correction) and two windows of Test B (answers it).

## What the script checks, so you know what a PASS means
- Pagination: IDs, exact counts, order and duplicates, compared with one unpaged read. It makes real multi-page requests. It is not a load test and does not use more than 1,000 rows.
- Races: each case starts from a verified state, and the final balances and stored statuses are checked. The zero-sum invariant is checked after each case.
- Safety: refuses a secret or service-role key, refuses any trip not named "ZZ Test M7", refuses a trip not created by Test A, refuses a non-empty trip for a race, and refuses writes without `M7_LIVE_WRITES=yes` and a matching `M7_CONFIRM_TRIP_ID`.

## If something fails
Send me the PASS/FAIL list (the lines only, no passwords) and the trip id. I will record the result and fix only a genuine defect.

## Membership messages from the script
The script now says exactly what is wrong: "query failed: ..." (the call itself failed), "is signed in but is not listed on this trip", "membership status is ..., not active", or "is an active member but not an admin". If you see "not listed", check the trip id and that this login is the one added to that trip. (An earlier version misread the database answer and wrongly said an active member was not active; that is fixed and tested in `scripts/live-m7-members.test.ts`.)
