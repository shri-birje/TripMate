# Android release APK: procedure

No release APK is published yet and the website has no download link. Binaries are never committed to Git; a release is a versioned GitHub Release asset with its SHA-256 in the notes.

## Before building
1. **Signing key:** create once with `keytool -genkeypair -v -storetype PKCS12 -keystore <OUTSIDE-REPO>/tripmate-release.jks -alias tripmate -keyalg RSA -keysize 2048 -validity 10000`; keep it and its passwords outside the repository and back it up in two places (losing it means future updates must ship as a different app).
2. **Production configuration:** the web address, Supabase URL and publishable key are compiled in from `EXPO_PUBLIC_*` at build time; build with the production values and check the result for development menus and secrets.
3. **Device check** of the release build: sign-in, Google sign-in, invitation links, photo picking and cropping, pull-to-refresh, Back navigation.
4. **Distribution rules:** check Google's current sideloading and developer-verification requirements for apps installed outside Play.

## Windows requirement (native build paths)
Release native builds create directories longer than 260 characters (e.g. `react-native-gesture-handler`'s codegen objects). Needed once per machine, following [Expo's guide](https://docs.expo.dev/troubleshooting/windows-long-paths/): enable `LongPathsEnabled=1` (admin, then reboot) and install CMake 3.31.6, which bundles Ninja 1.12 (`android sdk install "cmake;3.31.6"` or the SDK Manager). The 3.22.1 install can stay. `android.cmakeVersion=3.31.6` is written to `gradle.properties` by the plugin below.

## Build
`npx expo prebuild --platform android --no-install` regenerates `android/` (git-ignored). The local plugin `apps/app/plugins/withReleaseBuild.js` re-applies, every time: release signing from environment variables (`TRIPMATE_KEYSTORE`, `TRIPMATE_KEY_ALIAS`, `TRIPMATE_STORE_PASSWORD`; the build refuses to sign a release with the debug key), `allowBackup=false`, `android.cmakeVersion=3.31.6`, the short CMake staging directory and the longer wrapper timeout. `SYSTEM_ALERT_WINDOW` is blocked in `app.json`.

Build with the owner's private helper (kept outside the repository): it asks for the keystore password and the production Supabase URL and publishable key through hidden prompts, builds with `gradlew assembleRelease`, copies the APK to the release folder, prints the SHA-256 and clears every variable afterwards. Verify with `apksigner verify --print-certs` and install with Metro stopped.

The generated `android/` and `ios/` directories are git-ignored. No native change is needed beyond the packages in `apps/app/package.json`.
