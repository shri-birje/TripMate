# Android development build (TripMate)

Status: the debug APK builds on the PC (2026-12-08, Gradle BUILD SUCCESSFUL). Nothing has been verified on a physical device yet. Verification plan context: see the private development notes section 4/5. Google setup: [GOOGLE_AUTH_SETUP.md](GOOGLE_AUTH_SETUP.md).

Expo Go cannot run the Google flow; a development build is required.

## Compatibility (checked 2026-12-07, read-only)

| Package | Installed | Expected by SDK 58 | Note |
|---|---|---|---|
| expo | 58.0.25 | ~58.1.1 | minor drift |
| @expo/metro-runtime | 58.0.17 | ~58.0.18 | patch drift |
| expo-router | 58.0.31 | ~58.0.34 | patch drift |
| react-native | 0.88.1 | ok | |
| react | 19.3.0 | ok | |
| metro | 0.87.1 | ok | |
| expo-web-browser | 58.1.0 | ok | plugin configured |
| expo-secure-store | 58.0.3 | ok | |
| async-storage | 2.2.0 | ok | |
| expo-linking | 58.0.17 | ok | |
| safe-area-context / screens | 5.11.1 / 4.30.1 | ok | |
| reanimated / gesture-handler | 4.7.1 / 3.5.0 | ok | transitive, not used directly |
| expo-image-picker | 58.0.10 | ok | |
| expo-dev-client | not installed | to add | see below |

`expo-doctor`: 19/20 passed; the one failure is the 3 drifted packages above. Not auto-fixed. Upgrading them is optional and separate (`npx expo install expo expo-router @expo/metro-runtime`), do it only with approval.

## Config (apps/app/app.json)
- `android.package`: `com.tripmate.app` (ADDED; PERMANENT once published to Play, owner must approve or change BEFORE the first build; changing later means a different app). There is no iOS bundle identifier yet.
- scheme `tripmate`; Google redirect is `Linking.createURL('auth-callback')` (AuthProvider.tsx), so dev build uses `tripmate://auth-callback`; Supabase Auth redirect allow-list must contain it (and the dev-client form `exp+tripmate://` is NOT used by createURL in a standalone build).
- `userInterfaceStyle: automatic` (confirmed). Changing it needs a native rebuild.
- plugins: expo-router, expo-web-browser. `expo-dev-client` needs no plugin entry (autolinked config plugin).
- New Architecture and edge-to-edge are SDK 58 defaults (no flags in app.json). Keyboard handling on Android 15+ must be checked on device.
- Icons: icon.png, adaptive foreground/background/monochrome exist.
- Permissions: expo-image-picker (gallery) used for profile photo; no camera permission added. Verify the picker behaviour on device.
- The generated native projects are git-ignored: `apps/app/.gitignore` already lists `/android` and `/ios` (relative to apps/app), and since 2026-12-07 the root `.gitignore` also lists `/apps/app/android/` and `/apps/app/ios/` (paths relative to the repository root; the earlier note here that they were not ignored was wrong). Check with `git check-ignore -v apps/app/android/x`. Continuous Native Generation: never commit them.

## Prepare dependency (not run)
`cd E:\TripMate\apps\app; npx expo install expo-dev-client` (resolves the SDK 58 compatible version, expected ~58.x).

## PC commands (PowerShell)
Licences: D:\AndroidSdk\licenses\android-sdk-license exists with a hash (accepted). If Gradle later complains: `D:\AndroidSdk\cmdline-tools\latest\bin\sdkmanager.bat --sdk_root=D:\AndroidSdk --licenses`. JDK found: `D:\Java\jdk-17` (JDK 17 is what RN 0.8x / SDK 58 expects).

```powershell
# session
$env:ANDROID_HOME="D:\AndroidSdk"; $env:ANDROID_SDK_ROOT="D:\AndroidSdk"
$env:JAVA_HOME="D:\Java\jdk-17"
$env:GRADLE_USER_HOME="D:\DevelopmentCache\gradle"
$env:Path="$env:JAVA_HOME\bin;D:\AndroidSdk\platform-tools;$env:Path"
# persistent (new terminals only)
setx ANDROID_HOME D:\AndroidSdk; setx ANDROID_SDK_ROOT D:\AndroidSdk
setx JAVA_HOME D:\Java\jdk-17; setx GRADLE_USER_HOME D:\DevelopmentCache\gradle
# (add JDK bin and platform-tools to user PATH via System settings; avoid setx Path, it truncates)

java -version; adb devices        # phone must show "device", not "unauthorized"
cd E:\TripMate\apps\app
npx expo install expo-dev-client
npx expo prebuild --platform android   # creates local apps\app\android
npx expo run:android                   # builds with Gradle, installs on phone
# Metro for the dev build; EXPO_PUBLIC_* are inlined at bundle time (.env in apps\app is loaded)
$env:EXPO_PUBLIC_SITE_URL="<site url>"
npx expo start --dev-client -c --lan
New-NetFirewallRule -DisplayName "Metro 8081" -Direction Inbound -Protocol TCP -LocalPort 8081 -Action Allow -Profile Private   # admin
```
Gradle caches go to GRADLE_USER_HOME (D:); the generated `apps/app/android/` project (git-ignored) and `.cxx`/build output stay inside E:\TripMate\apps\app. Supabase vars come from apps\app\.env (EXPO_PUBLIC_SUPABASE_URL, _PUBLISHABLE_KEY, EXPO_PUBLIC_API_BASE_URL).

Success signs: `BUILD SUCCESSFUL`, app installs and opens, Metro lists the device and bundles.

Common failures: wrong JAVA_HOME/JDK (use 17); licences; missing NDK (27.1.12297006 present; Gradle may want the version RN pins and will try to download it); Windows 260-char path limit with CMake/ninja in long E:\ paths (enable LongPathsEnabled in registry, or build from a short path such as E:\tm); Gradle daemon memory (add `org.gradle.jvmargs=-Xmx4g` in android\gradle.properties); antivirus locking build dirs; phone not on same Wi-Fi or firewall blocking 8081 (dev builds allow cleartext Metro; release builds do not).

## Needs the physical phone
USB debugging, device authorisation, install, OAuth, browser opening, keyboard/pickers, Light/Dark appearance, haptics on long-press, photo upload. PC-side only: env vars, prebuild, Gradle build, Metro, firewall, typecheck.

## Device checklist (ALL NOT yet verified)
- [ ] Email sign-in / sign-up
- [ ] Google OAuth: cancel, success, airplane-mode error, return while signed in, invite then Google then back to invite, legal gate after Google
- [ ] Public info links open in external browser
- [ ] Light/Dark choice applies on the phone and survives restart
- [ ] Pickers with keyboard open (edge-to-edge)
- [ ] Profile photo upload
- [ ] Invitations
- [ ] Repayments
- [ ] Insights
- [ ] Error states

## Windows long-path fix (needed once)
The native (CMake) build mirrors absolute source paths and exceeds Windows' 260-character limit (symptom: `ninja: error: mkdir(...): No such file or directory`). Either enable long paths (admin PowerShell: `Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' LongPathsEnabled 1`, then reboot), or point the staging directory at a short path in the generated, git-ignored `android/app/build.gradle`: inside `android { }` add `externalNativeBuild { cmake { buildStagingDirectory = file("D:/b") } }`. Re-apply after `expo prebuild --clean`. The Gradle wrapper download can also time out on slow networks: raise `networkTimeout` in `android/gradle/wrapper/gradle-wrapper.properties`.

Build only (no phone): `cd apps\app\android; .\gradlew.bat assembleDebug` gives `app\build\outputs\apk\debug\app-debug.apk`.


## Phone shows "development build crashed" or a blank screen
Symptom: the dev launcher reports a crash or shows `java.net.ConnectException` / `SocketTimeoutException: failed to connect to /127.0.0.1 (port 8081)`; Metro never prints "Android Bundled". Cause seen on 2026-12-09: the USB `adb reverse` tunnel was listed but never forwarded connections to the PC, so the app could not download its JavaScript. Check from the PC: `adb shell "printf 'GET /status HTTP/1.0\r\n\r\n' | nc -w 6 127.0.0.1 8081"` should print `HTTP/1.1 200`; if it times out, the tunnel is broken.

Workaround that does not need USB forwarding (phone and PC on the same Wi-Fi):
```powershell
cd E:\TripMate\apps\app
$env:REACT_NATIVE_PACKAGER_HOSTNAME="<PC Wi-Fi IPv4>"
npx expo start --dev-client --lan --port 8082
adb shell am start -a android.intent.action.VIEW -d "exp+tripmate://?__expo_url=http%3A%2F%2F<PC Wi-Fi IPv4>%3A8082" com.tripmate.app
```
The app should then log `Running "main"` and show the sign-in screen. A `ClassNotFoundException: expo.modules.splashscreen.SplashScreenManager` line from DevLauncherController is logged but did not stop the app from rendering. The dependency drift (expo 58.0.25 vs ~58.1.1) was not the cause. The first launch also shows Expo's developer-menu introduction; tap Continue.

## Permissions and `expo prebuild`
The app asks for no camera, microphone or storage permission: profile photos use the system photo picker, which shows only the chosen photo. `app.json` declares this: the `expo-image-picker` plugin has `cameraPermission` and `microphonePermission` set to `false`, and `android.blockedPermissions` lists `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE`. The generated `AndroidManifest.xml` then carries `tools:node="remove"` for all four. Check the built APK with `aapt dump permissions app-debug.apk` (the SDK build-tools): it should list INTERNET, VIBRATE, SYSTEM_ALERT_WINDOW (debug builds only), network-state and biometric entries from other modules, and none of the four above.

`npx expo prebuild --platform android` rewrites `android/app/build.gradle` and `gradle-wrapper.properties`. After every prebuild, re-apply the two local Windows settings from the long-path section above (the short `buildStagingDirectory` and a longer `networkTimeout`), then build.
