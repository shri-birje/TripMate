import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import type { Preference } from '../../theme/scheme';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Section, Row } from '../../features/profile/SettingsGroup';
import { Icon } from '../../components/Icon';
import { Screen } from '../../components/Screen';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useAuth } from '../../features/auth/AuthProvider';
import { useInfoLink } from '../../lib/publicSite';
import { useChangeTheme } from '../../features/profile/themeSync';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';

const INFO_LINKS = [
  { page: 'help', label: 'Help Center' },
  { page: 'about', label: 'About TripMate' },
  { page: 'privacy', label: 'Privacy Policy' },
  { page: 'terms', label: 'Terms and Conditions' },
  { page: 'photo-credits', label: 'Photo credits' },
] as const;

const THEME_OPTIONS: { value: Preference; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

/**
 * Settings, in groups: Preferences (Appearance), Account (Privacy and data, in the app), Help and information (public pages, opened by the one helper
 * in lib/publicSite.ts: new tab on the web, device browser on a phone) and, last, Sign out.
 */
export default function SettingsScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { signOut } = useAuth();
  const infoLink = useInfoLink();
  const theme = useChangeTheme();
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  async function doSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    const result = await signOut();
    if (!result.ok) {
      setSignOutError(result.message);
      setSigningOut(false);
    }
    // On success the route guard moves the person away from the signed-in screens.
  }

  return (
    <Screen>
      <View style={{ marginTop: spacing.sm, gap: spacing.sm }}>
        <Pressable
          testID="settings-back"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
          role="link"
          aria-label="Back to Profile"
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start' }}
        >
          <Icon name="back" color={colors.primaryText} size={22} />
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            Profile
          </AppText>
        </Pressable>
        <AppText variant="title">Settings</AppText>
      </View>

      <Section title="Preferences">
        <View style={{ padding: spacing.md, gap: spacing.sm + 4 }}>
          <AppText style={{ fontWeight: '600' }}>Appearance</AppText>
          <SegmentedControl label="Appearance" testIDPrefix="theme" options={THEME_OPTIONS} value={theme.preference} onChange={theme.change} />
          <AppText variant="small" tone="secondary">
            System follows your device's Light or Dark setting. Your choice is kept on this device, including through sign-in and sign-out, and saved to your account for your other devices.
          </AppText>
          {theme.saveError && (
            <Banner kind="error" testID="theme-error">
              {theme.saveError}
            </Banner>
          )}
        </View>
      </Section>

      <Section title="Account">
        <Row testID="open-privacy-data" label="Privacy and data" detail="What we hold, download your data" onPress={() => router.push('/privacy-data')} />
      </Section>

      <Section title="Help and information">
        {INFO_LINKS.map((l, n) => {
          const link = infoLink(l.page);
          return <Row key={l.page} testID={`settings-info-${l.page}`} label={l.label} divider={n > 0} onPress={link.onPress} link={link} />;
        })}
      </Section>

      <View style={{ gap: spacing.sm }}>
        {signOutError && (
          <Banner kind="error" testID="signout-error">
            {signOutError}
          </Banner>
        )}
        <Button testID="sign-out" label="Sign out" variant="secondary" onPress={doSignOut} loading={signingOut} />
      </View>
    </Screen>
  );
}
