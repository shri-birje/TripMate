import { Link, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthProvider';
import { AuthShell } from '../../features/auth/AuthShell';
import { RECOVERY_RESEND_SECONDS } from '../../features/auth/passwordRecovery';
import { spacing } from '../../theme/tokens';

/**
 * Forgot password. Supabase emails a one-time link (PKCE) that returns to /reset-password. The answer is the same for every well-formed
 * address, so this screen never reveals who has an account. "Send again" waits a minute (Supabase also rate-limits recovery emails).
 */
export default function ForgotPasswordScreen() {
  const { requestPasswordReset } = useAuth();
  const { email: emailParam } = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(typeof emailParam === 'string' ? emailParam : ''); // carried over from sign-in or sign-up
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  async function send() {
    if (busy || cooldown > 0) return;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    const result = await requestPasswordReset({ email });
    setBusy(false);
    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      setFormError(result.fieldErrors ? null : result.message);
      return;
    }
    setSentTo(email.trim().toLowerCase());
    setCooldown(RECOVERY_RESEND_SECONDS);
  }

  if (sentTo) {
    return (
      <AuthShell title="Check your email" subtitle="One more step to choose a new password." nativeTitle="TripMate" nativeSubtitle="Check your email.">
        <Card>
          <Banner kind="success" testID="reset-sent">
            {`If ${sentTo} can be used to reset a password, a link is on its way.`}
          </Banner>
          <AppText variant="small" tone="secondary">
            It can take a few minutes. Check your spam folder too. Open the link on this device, in the same browser or app where you asked for it: a link opened somewhere else cannot be used.
          </AppText>
          {formError && <Banner kind="error" testID="form-error">{formError}</Banner>}
          <Button
            testID="resend"
            variant="secondary"
            label={cooldown > 0 ? `Send again in ${cooldown}s` : 'Send again'}
            onPress={send}
            loading={busy}
            disabled={cooldown > 0}
          />
        </Card>
        <BackToSignIn />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter your email and we will send you a link."
      nativeTitle="TripMate"
      nativeSubtitle="Reset your password. Enter your email and we will send you a link."
    >
      <Card>
        {formError && <Banner kind="error" testID="form-error">{formError}</Banner>}
        <TextField
          testID="email"
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={fieldErrors.email}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="go"
          onSubmitEditing={send}
        />
        <Button testID="submit" label="Send reset link" onPress={send} loading={busy} />
        <AppText variant="small" tone="secondary">
          Signed up with Google? Go back and choose Continue with Google instead.
        </AppText>
      </Card>
      <BackToSignIn />
    </AuthShell>
  );
}

function BackToSignIn() {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.xs }}>
      <AppText tone="secondary">Remembered it?</AppText>
      <Link href="/sign-in" accessibilityRole="link">
        <AppText tone="brand" style={{ fontWeight: '600' }}>
          Back to sign in
        </AppText>
      </Link>
    </View>
  );
}
