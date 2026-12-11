# Android release APK: procedure

No release APK is published yet and the website has no download link. Binaries are never committed to Git; a release is a versioned GitHub Release asset with its SHA-256 in the notes.

## Before building
1. **Signing key:** create once with `keytool -genkeypair -v -storetype PKCS12 -keystore <OUTSIDE-REPO>/tripmate-release.jks -alias tripmate -keyalg RSA -keysize 2048 -validity 10000`; keep it and its passwords outside the repository and back it up in two places (losing it means future updates must ship as a different app).
2. **Production configuration:** the web address, Supabase URL and publishable key are compiled in from `EXPO_PUBLIC_*` at build time; build with the production values and check the result for development menus and secrets.
3. **Device check** of the release build: sign-in, Google sign-in, invitation links, photo picking and cropping, pull-to-refresh, Back navigation.
4. **Distribution rules:** check Google's current sideloading and developer-verification requirements for apps installed outside Play.

## Build
`expo prebuild`, apply the two Gradle workarounds noted in [ANDROID_DEV_BUILD.md](ANDROID_DEV_BUILD.md) (build staging directory, wrapper timeout), configure signing from environment variables, then `./gradlew assembleRelease`. Verify with `apksigner verify --print-certs` and install it with Metro stopped.

The generated `android/` and `ios/` directories are git-ignored. No native change is needed for the current feature set beyond the packages in `apps/app/package.json`.
