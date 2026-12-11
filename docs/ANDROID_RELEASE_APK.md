# Direct Android APK download: status and procedure (deferred)

**Status: not built, not published, no download link on the website.** The optional APK download was evaluated and deliberately deferred so it cannot delay the website deployment. Nothing in the app or the landing page refers to it.

## Why it is deferred

A standalone release APK is straightforward to build with the existing local toolchain (Android SDK, JDK, Gradle on D:), but it needs decisions and checks that belong to you and to a physical device:

1. **A release signing key.** One has to be created (`keytool`), kept **outside the repository**, and backed up by you (losing it means every future update must be a different app). I will not generate or rotate a key without your approval.
2. **Production configuration baked into the build.** The web address, Supabase URL and publishable key are compiled in at build time from the environment. The build must run with the production values, and the result must be checked for development menus and leaked secrets.
3. **A physical-device test** of the release build: sign-in, Google sign-in, invitation links, photo picking and cropping, pull-to-refresh, Back navigation.
4. **Current sideloading and developer-verification rules.** Google is introducing developer verification for apps installed outside Play on certified Android devices (phased in from 2026). Check the current requirements and the tester devices before distributing.
5. **Hosting:** a versioned GitHub Release asset with a published SHA-256 checksum. Binaries are never committed to Git.

## No native change is needed by this batch

Everything in this batch (pull-to-refresh, bounce, photo cropping, covers, tabs, sync) uses libraries already in the development build (`expo-image-picker`, `expo-image-manipulator`, React Native's own `RefreshControl`). The existing development APK keeps working with Metro. No rebuild is required for these features.

## Procedure when you approve it (about an hour)

1. Create the key once: `keytool -genkeypair -v -storetype PKCS12 -keystore <OUTSIDE-REPO>/tripmate-release.jks -alias tripmate -keyalg RSA -keysize 2048 -validity 10000`. Back it up in two places. Never commit it or its passwords.
2. Put the production `EXPO_PUBLIC_*` values in the build environment, run `expo prebuild`, re-apply the two known Gradle workarounds from `docs/ANDROID_DEV_BUILD.md` (build staging directory on D:, wrapper timeout), configure signing from environment variables, and run `./gradlew assembleRelease`.
3. Verify: `apksigner verify --print-certs`, open it on the phone with Metro stopped, run the checklist above.
4. After approval: upload to a draft GitHub Release `v<version>`, publish `SHA-256` in the release notes, then add the landing-page section (Download for Android, Open web app, version, file size, install steps, early-access wording). iPhone users keep using the website.
