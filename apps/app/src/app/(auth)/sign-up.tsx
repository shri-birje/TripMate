import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { PASSWORD_MIN, SignUpSchema, validate } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthProvider';
import { AuthShell } from '../../features/auth/AuthShell';
import { GoogleButton } from '../../features/auth/GoogleButton';
import { ConsentChecks, NO_CONSENT, requiredTicked, type ConsentValues } from '../../features/legal/ConsentChecks';
import { readCurrentVersions, type LegalClient } from '../../features/legal/legalService';
import { pendingConsent } from '../../lib/pendingConsent';
import { supabase } from '../../lib/supabase';
import { spacing } from '../../theme/tokens';

export default function SignUpScreen() {
  const { signUp } = useAuth();
  const router = useRouter();
  const { email: emailParam } = useLocalSearchParams<{ email?: string }>();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState(typeof emailParam === 'string' ? emailParam : ''); // carried over from the sign-in screen
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmationSentTo, setConfirmationSentTo] = useState<string | null>(null);
  const [consent, setConsent] = useState<ConsentValues>(NO_CONSENT);
  const [consentError, setConsentError] = useState<string | undefined>(undefined);
  // the versions in force right now, so what is remembered is exactly what the person was shown
  const [versions, setVersions] = useState<{ terms: string; privacy: string } | null>(null);
  useEffect(() => {
    if (supabase) void readCurrentVersions(supabase as unknown as LegalClient).then(setVersions);
  }, []);

  async function submit() {
    if (busy) return;
    const consented = requiredTicked(consent);
    setConsentError(consented ? undefined : 'Please accept the Terms of service and agree to the Privacy notice to create an account.');
    if (!consented) {
      // still show the field messages, so one tap tells the person everything that is missing; nothing is sent
      const v = validate(SignUpSchema, { displayName, email, password });
      setFieldErrors(v.ok ? {} : v.errors);
      return;
    }
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    const result = await signUp({ displayName, email, password });
    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      setFormError(result.fieldErrors ? null : result.message);
      setBusy(false);
      return;
    }
    if (result.outcome === 'confirm_email') {
      setConfirmationSentTo(email.trim().toLowerCase());
      setBusy(false);
    }
    // remember exactly what was ticked, for the first signed-in session (the server records it then; see LegalGate)
    if (versions) pendingConsent.remember({ terms: versions.terms, privacy: versions.privacy });
    // 'signed_in': the route guard moves the person to the home screen.
  }

  if (confirmationSentTo) {
    return (
      <AuthShell title="Check your email" subtitle="One more step to finish creating your account.">
        <Card>
          <Banner kind="success" testID="confirm-sent">
            Almost there! Check your inbox.
          </Banner>
          <AppText>
            {`If ${confirmationSentTo} can be used for a new account, a confirmation email is on its way. Open the link in it, then sign in.`}
          </AppText>
          <AppText variant="small" tone="secondary" testID="existing-account-hint">
            Already have an account with this email? Sign in instead, or reset your password if you have forgotten it.
          </AppText>
          <AppText variant="small" tone="secondary">
            Nothing arrived? Check your spam folder, wait a few minutes, or try again.
          </AppText>
          <AppText variant="small" tone="secondary">
            Signed up with Google for this address before? Use Continue with Google on the sign-in screen instead. No confirmation email is needed.
          </AppText>
          <Button testID="sign-in-instead" label="Sign in instead" onPress={() => router.replace(`/sign-in?email=${encodeURIComponent(confirmationSentTo)}`)} />
          <Button testID="forgot-instead" variant="secondary" label="Forgot password?" onPress={() => router.replace(`/forgot-password?email=${encodeURIComponent(confirmationSentTo)}`)} />
        </Card>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account" subtitle="Plan trips and split costs with your friends.">
      <Card>
        <GoogleButton note="With Google you will be asked to accept the Terms of service and the Privacy notice right after signing in." />
        {formError && <Banner kind="error" testID="form-error">{formError}</Banner>}
        <TextField
          testID="displayName"
          label="Your name"
          value={displayName}
          onChangeText={setDisplayName}
          error={fieldErrors.displayName}
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
          returnKeyType="next"
          maxLength={80}
        />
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
          returnKeyType="next"
        />
        <TextField
          testID="password"
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={fieldErrors.password}
          helper={`At least ${PASSWORD_MIN} characters, with a letter and a number.`}
          secret
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="go"
          onSubmitEditing={submit}
        />
        <ConsentChecks value={consent} onChange={(v) => { setConsent(v); setConsentError(undefined); }} error={consentError} />
        <Button testID="submit" label="Create account" onPress={submit} loading={busy} />
      </Card>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.xs }}>
        <AppText tone="secondary">Already have an account?</AppText>
        <Link href={`/sign-in?email=${encodeURIComponent(email.trim())}`} accessibilityRole="link" testID="to-sign-in">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            Sign in
          </AppText>
        </Link>
      </View>
    </AuthShell>
  );
}
