import { PASSWORD_MIN } from '@tripmate/core';
import * as Linking from 'expo-linking';
import { Link, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { AppText } from '../components/AppText';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { TextField } from '../components/TextField';
import { useAuth } from '../features/auth/AuthProvider';
import { AuthShell } from '../features/auth/AuthShell';
import { EXPIRED_LINK, NO_LINK, UNUSABLE_HERE, parseRecoveryLanding } from '../features/auth/passwordRecovery';
import { spacing } from '../theme/tokens';

/** One-time codes already handed to the exchange in this run (a re-render or a repeated link event must not use a code twice). */
const attempted = new Set<string>();
/**
 * The email-link token, kept in memory once it has been read from the address, so the address can be replaced with the bare page (the token must not
 * stay in the address bar). In memory only: a reload after the first read asks the person to open the link again.
 */
let carriedToken: string | null = null;
/** Set once the address has been replaced with the bare page (see the effect below). */
let addressCleaned = false;

/**
 * Where a password-reset link returns to.
 *
 *   recovering   (a recovery session exists) -> the new-password form. This is the ONLY screen a recovery session can reach.
 *   otherwise    -> a plain explanation: expired or used link, a link opened somewhere other than where it was requested, or no link at all.
 *
 * The website's Supabase client exchanges the code from the address by itself; on the phone this screen hands the code to the exchange once.
 * The address is read only to decide which message to show; the code is never displayed or logged.
 */
export default function ResetPasswordScreen() {
  const { state, beginPasswordRecovery, beginTokenPasswordRecovery, completePasswordRecovery, cancelPasswordRecovery } = useAuth();
  const router = useRouter();
  const linkingUrl = Linking.useLinkingURL();
  const url = Platform.OS === 'web' ? (typeof window !== 'undefined' ? window.location.href : null) : linkingUrl;
  const landing = useMemo(() => parseRecoveryLanding(url, Linking.createURL('reset-password')), [url]);

  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const recovering = state.status === 'recovering';
  const phoneCode = Platform.OS !== 'web' && landing.kind === 'code' ? landing.code : null;
  if (landing.kind === 'token') carriedToken = landing.tokenHash;
  const tokenHash = carriedToken;
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenProblem, setTokenProblem] = useState<string | null>(null);
  // The token is now in memory: replace the address with the bare page so it is not left in the address bar, history, screenshots or referrers.
  useEffect(() => {
    if (addressCleaned || landing.kind !== 'token' || Platform.OS !== 'web') return;
    addressCleaned = true; // once for the whole run: the page remounts when the address changes, and must not replace it again
    router.replace('/reset-password');
  }, [landing.kind, router]);

  // Verified only after the person taps Continue (never on arrival), so a link scanner that opens the email cannot use it up.
  async function continueWithToken() {
    if (!tokenHash || tokenBusy || attempted.has(tokenHash)) return; // a second tap or a repeated event never sends the token twice
    attempted.add(tokenHash);
    setTokenBusy(true);
    setTokenProblem(null);
    const r = await beginTokenPasswordRecovery(tokenHash);
    setTokenBusy(false);
    if (r.ok) carriedToken = null;
    else {
      if (r.message !== EXPIRED_LINK) attempted.delete(tokenHash); // a network problem may be retried; an expired or used link may not
      setTokenProblem(r.message);
    }
  }

  // Phone: exchange the one-time code once.
  useEffect(() => {
    if (!phoneCode || recovering || state.status === 'loading' || attempted.has(phoneCode)) return;
    attempted.add(phoneCode);
    void beginPasswordRecovery(phoneCode).then((r) => {
      if (!r.ok) setLinkProblem(r.message);
    });
  }, [phoneCode, recovering, state.status, beginPasswordRecovery]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    const result = await completePasswordRecovery({ password, confirmPassword });
    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      setFormError(result.fieldErrors ? null : result.message);
      setBusy(false);
      return;
    }
    router.replace('/sign-in?reset=done'); // every session was ended; the person signs in again with the new password
  }

  async function cancel() {
    if (busy) return;
    setBusy(true);
    await cancelPasswordRecovery();
    setBusy(false);
    router.replace('/sign-in');
  }

  if (recovering) {
    return (
      <AuthShell
        title="Choose a new password"
        subtitle="You will sign in again with it afterwards."
        nativeTitle="TripMate"
        nativeSubtitle="Choose a new password. You will sign in again with it afterwards."
      >
        <Card>
          {formError && <Banner kind="error" testID="form-error">{formError}</Banner>}
          <TextField
            testID="new-password"
            label="New password"
            value={password}
            onChangeText={setPassword}
            error={fieldErrors.password}
            helper={`At least ${PASSWORD_MIN} characters, with a letter and a number.`}
            secret
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            returnKeyType="next"
          />
          <TextField
            testID="confirm-password"
            label="Confirm new password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            error={fieldErrors.confirmPassword}
            secret
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          <Button testID="submit" label="Update password" onPress={submit} loading={busy} />
          <Button testID="cancel" variant="ghost" label="Cancel" onPress={cancel} disabled={busy} />
        </Card>
      </AuthShell>
    );
  }

  if (tokenHash && !recovering) {
    const dead = tokenProblem === EXPIRED_LINK;
    return (
      <AuthShell title="Reset your password" subtitle="Continue to choose a new password." nativeTitle="TripMate" nativeSubtitle="Continue to choose a new password.">
        <Card>
          {tokenProblem ? (
            <Banner kind="error" testID="link-problem">
              {tokenProblem}
            </Banner>
          ) : (
            <AppText tone="secondary" testID="token-explain">
              Tap Continue to open the reset. TripMate checks the link only when you tap it, so an email scanner cannot use it up.
            </AppText>
          )}
          {dead ? (
            <Button testID="request-new" label="Request a new link" onPress={() => router.replace('/forgot-password')} />
          ) : (
            <Button testID="continue-reset" label="Continue" onPress={() => void continueWithToken()} loading={tokenBusy} />
          )}
        </Card>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.xs }}>
          <Link href="/sign-in" accessibilityRole="link">
            <AppText tone="brand" style={{ fontWeight: '600' }}>
              Back to sign in
            </AppText>
          </Link>
        </View>
      </AuthShell>
    );
  }

  // The phone is still turning the one-time code into a recovery session.
  if (phoneCode && !linkProblem) {
    return (
      <AuthShell title="Checking your link" subtitle="One moment." nativeTitle="TripMate" nativeSubtitle="Checking your reset link...">
        <Card>
          <AppText tone="secondary" testID="checking-link">
            Checking your reset link...
          </AppText>
        </Card>
      </AuthShell>
    );
  }

  const message =
    linkProblem ??
    (landing.kind === 'link_error' ? EXPIRED_LINK : landing.kind === 'code' ? UNUSABLE_HERE : NO_LINK);
  return (
    <AuthShell title="Reset link" subtitle="This link can't be used." nativeTitle="TripMate" nativeSubtitle="This reset link can't be used.">
      <Card>
        <Banner kind="error" testID="link-problem">
          {message}
        </Banner>
        <Button testID="request-new" label="Request a new link" onPress={() => router.replace('/forgot-password')} />
      </Card>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.xs }}>
        <Link href="/sign-in" accessibilityRole="link">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            Back to sign in
          </AppText>
        </Link>
      </View>
    </AuthShell>
  );
}
