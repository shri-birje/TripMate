import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { defaultTripCurrency, isSupportedCurrency, type CurrencyCode, type Profile } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Screen } from '../../components/Screen';
import { CurrencyPicker } from '../../features/trips/CurrencyPicker';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthProvider';
import { useProfile, useUpdateProfileDetails } from '../../features/profile/profileApi';
import { useMyAvatarPath } from '../../features/profile/avatarApi';
import { PhotoControls } from '../../features/profile/PhotoControls';
import { ProfileError } from '../../features/profile/profileService';
import { spacing } from '../../theme/tokens';
import { Row, Section } from '../../features/profile/SettingsGroup';
import { ProfileSkeleton } from '../../components/skeletons';

interface Form {
  displayName: string;
  upiId: string;
  preferredCurrency: CurrencyCode;
}

const formFrom = (p: Profile): Form => ({
  displayName: p.displayName,
  upiId: p.upiId ?? '',
  preferredCurrency: defaultTripCurrency(p.preferredCurrency),
});

export default function ProfileScreen() {
  const router = useRouter();
  const { state } = useAuth();
  const { data: profile, isPending, error, refetch } = useProfile();
  const update = useUpdateProfileDetails();
  const myAvatar = useMyAvatarPath();

  const [form, setForm] = useState<Form | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Fill the form once when a profile first arrives (and again only if a different account's profile loads),
  // so a background refresh can never overwrite what the person is typing.
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (profile && loadedFor.current !== profile.id) {
      loadedFor.current = profile.id;
      setForm(formFrom(profile));
    }
  }, [profile]);

  const dirty = !!profile && !!form && JSON.stringify(form) !== JSON.stringify(formFrom(profile));

  function edit(patch: Partial<Form>) {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setSaved(false);
    setFormError(null);
  }

  async function save() {
    if (!form || update.isPending) return;
    setFieldErrors({});
    setFormError(null);
    try {
      const updated = await update.mutateAsync(form);
      setForm(formFrom(updated));
      setSaved(true);
    } catch (e) {
      if (e instanceof ProfileError) {
        setFieldErrors(e.fieldErrors ?? {});
        setFormError(e.fieldErrors ? null : e.message);
      } else {
        setFormError('Something went wrong. Please try again.');
      }
    }
  }

  return (
    <Screen>
      <View style={{ marginTop: spacing.sm }}>
        <AppText variant="title">Profile</AppText>
      </View>

      {profile && (
        <View style={{ alignItems: 'center', gap: 2, paddingVertical: 0 }}>
          <PhotoControls name={profile.displayName} path={myAvatar.data ?? null} />
          <AppText variant="heading" testID="profile-heading-name">{profile.displayName}</AppText>
          <AppText variant="small" tone="secondary" testID="profile-email">
            {state.status === 'signedIn' ? (state.email ?? '') : ''}
          </AppText>
        </View>
      )}

      {isPending && <ProfileSkeleton testID="profile-loading" />}

      {error && !profile && (
        <Card>
          <Banner kind="error" testID="profile-error">{error.message}</Banner>
          <Button testID="profile-retry" label="Try again" variant="secondary" onPress={() => void refetch()} />
        </Card>
      )}

      {profile && form && (
        <Section title="Your details">
          <View style={{ padding: spacing.md, gap: spacing.sm + 4 }}>
            {formError && <Banner kind="error" testID="save-error">{formError}</Banner>}
            {saved && <Banner kind="success" testID="save-ok">Saved.</Banner>}
            <TextField
              testID="profile-name"
              label="Your name"
              value={form.displayName}
              onChangeText={(v) => edit({ displayName: v })}
              error={fieldErrors.displayName}
              autoCapitalize="words"
              autoComplete="name"
              maxLength={80}
            />
            <TextField
              testID="profile-upi"
              label="UPI ID (optional)"
              value={form.upiId}
              onChangeText={(v) => edit({ upiId: v })}
              error={fieldErrors.upiId}
              helper="Only used to help friends pay you. Shared with people on your trips."
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="name@bank"
            />
            <CurrencyPicker
              label="Default currency"
              testID="currency"
              value={form.preferredCurrency}
              onChange={(c) => isSupportedCurrency(c) && edit({ preferredCurrency: c })}
              helper="Used as the starting currency for new trips only. Existing trips keep their own."
            />
            {fieldErrors.preferredCurrency && <AppText variant="small" tone="error">{fieldErrors.preferredCurrency}</AppText>}
            <Button testID="save-profile" label="Save changes" onPress={save} loading={update.isPending} disabled={!dirty} />
          </View>
        </Section>
      )}

      {/* Website: Settings is reached from here. Phone and tablet app: Home, three-dot menu, Settings (no duplicate entry on this page). */}
      {Platform.OS === 'web' && (
        <Section title="Account">
          <Row testID="open-settings" label="Settings" detail="Appearance, privacy and data, help, sign out" onPress={() => router.push('/settings')} />
        </Section>
      )}
    </Screen>
  );
}
