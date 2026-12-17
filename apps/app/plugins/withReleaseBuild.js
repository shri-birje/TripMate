// Re-applies the local release-build settings after every `expo prebuild` (android/ is generated and git-ignored):
// env-var release signing (never the debug key), no Android backup of app data, short CMake staging dir, longer wrapper timeout.
const fs = require('fs');
const path = require('path');
const { withAppBuildGradle, withAndroidManifest, withDangerousMod, withGradleProperties } = require('@expo/config-plugins');

const SIGNING = `
            // TripMate release signing: environment variables only (see docs/ANDROID_RELEASE_APK.md).
            if (System.getenv('TRIPMATE_KEYSTORE')) {
                signingConfig signingConfigs.create('tripmateRelease') {
                    storeFile file(System.getenv('TRIPMATE_KEYSTORE'))
                    storePassword System.getenv('TRIPMATE_STORE_PASSWORD')
                    keyAlias System.getenv('TRIPMATE_KEY_ALIAS') ?: 'tripmate'
                    keyPassword System.getenv('TRIPMATE_STORE_PASSWORD')
                }
            } else if (gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }) {
                throw new GradleException('TRIPMATE_KEYSTORE is not set: refusing to sign a release with the debug key.')
            }
`;

module.exports = (config) => {
  // Windows long paths: CMake 3.31.6 bundles Ninja 1.12 (long-path aware). https://docs.expo.dev/troubleshooting/windows-long-paths/
  config = withGradleProperties(config, (c) => {
    c.modResults = c.modResults.filter((i) => i.key !== 'android.cmakeVersion');
    c.modResults.push({ type: 'property', key: 'android.cmakeVersion', value: '3.31.6' });
    return c;
  });
  config = withAppBuildGradle(config, (c) => {
    let s = c.modResults.contents;
    if (!s.includes('tripmateRelease')) {
      s = s.replace(/(release \{\s*\n)([^\n]*\n)*?\s*signingConfig signingConfigs\.debug\n/, (m, head) => head + SIGNING);
    }
    if (!s.includes('buildStagingDirectory')) {
      s = s.replace(/(android \{\n)/, '$1    externalNativeBuild { cmake { buildStagingDirectory = file("D:/b") } }\n');
    }
    c.modResults.contents = s;
    return c;
  });
  config = withAndroidManifest(config, (c) => {
    c.modResults.manifest.application[0].$['android:allowBackup'] = 'false';
    return c;
  });
  return withDangerousMod(config, ['android', (c) => {
    const p = path.join(c.modRequest.platformProjectRoot, 'gradle/wrapper/gradle-wrapper.properties');
    if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/networkTimeout=\d+/, 'networkTimeout=180000'));
    return c;
  }]);
};
