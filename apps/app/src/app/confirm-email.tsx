import * as Linking from 'expo-linking';
import { Link, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { AppText } from '../components/AppText';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { AuthShell } from '../features/auth/AuthShell';
import { addressParams, splitAddress } from '../features/auth/callbackAddress';
import { readTokenLink, type TokenLink } from '../features/auth/authLinks';
import { confirmEmailToken } from '../features/auth/emailConfirmation';
import { readSupabaseConfig } from '../lib/supabaseConfig';
import { publicEnv } from '../lib/env';
import { spacing } from '../theme/tokens';

/** The link's token, kept in memory once read (see reset-password.tsx): the address is replaced with the bare page. */
let carried: TokenLink | 'invalid' | null | undefined;
/** Set once the address has been replaced with the bare page (see the effect below). */
let addressCleaned = false;

/**
 * Where the link in a confirmation email (sign-up) or an email-change email goes. It confirms the address on the server and does NOT sign anyone in
 * on this device: the person signs in afterwards as usual. Confirmation is only sent when the person taps the button (see authLinks.ts).
 */
export default function ConfirmEmailScreen() {
  const router = useRouter();
  const linkingUrl = Linking.useLinkingURL();
  const url = Platform.OS === 'web' ? (typeof window !== 'undefined' ? window.location.href : null) : linkingUrl;
  const [link] = useState<TokenLink | 'invalid' | null>(() => {
    if (carried !== undefined) return carried;
    const parts = url ? splitAddress(url) : null;
    if (!parts) return null;
    const params = addressParams(parts);
    const kind = params.get('type') === 'email_change' ? 'email_change' : 'signup';
    const found = readTokenLink(params, kind);
    carried = found === 'invalid' ? 'invalid' : found;
    return carried;
  });
  const captured = useRef(link);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The token is in memory now: replace the address with the bare page (web).
  useEffect(() => {
    if (addressCleaned || !captured.current || Platform.OS !== 'web') return;
    addressCleaned = true; // once for the whole run: the page remounts when the address changes, and must not replace it again
    router.replace('/confirm-email');
  }, [router]);

  async function confirm() {
    const l = captured.current;
    if (!l || typeof l === 'string' || busy || done) return;
    const cfg = readSupabaseConfig(publicEnv);
    if (!cfg.ok) {
      setProblem('The app is not connected to its server yet. Please try again later.');
      return;
    }
    setBusy(true);
    setProblem(null);
    const r = await confirmEmailToken(fetch, cfg.url, cfg.key, { tokenHash: l.tokenHash, type: l.type === 'email_change' ? 'email_change' : 'signup' });
    setBusy(false);
    if (r.ok) {
      carried = null;
      setDone(true);
    }
    else setProblem(r.message);
  }

  const invalid = captured.current === 'invalid' || captured.current === null;
  return (
    <AuthShell title="Confirm your email" subtitle="One tap to confirm this address." nativeTitle="TripMate" nativeSubtitle="Confirm your email address.">
      <Card>
        {done ? (
          <>
            <AppText variant="heading" testID="confirmed">
              Your email is confirmed.
            </AppText>
            <AppText tone="secondary">You can sign in now.</AppText>
            <Button testID="go-sign-in" label="Sign in" onPress={() => router.replace('/sign-in')} />
          </>
        ) : invalid ? (
          <>
            <Banner kind="error" testID="confirm-problem">
              This link can't be used. Request a new confirmation email from sign-up, or sign in if your address is already confirmed.
            </Banner>
            <Button testID="go-sign-in" label="Go to sign in" variant="secondary" onPress={() => router.replace('/sign-in')} />
          </>
        ) : (
          <>
            {problem && (
              <Banner kind="error" testID="confirm-problem">
                {problem}
              </Banner>
            )}
            {!problem && (
              <AppText tone="secondary" testID="confirm-explain">
                Tap the button to confirm this email address. You will then sign in as usual.
              </AppText>
            )}
            <Button testID="confirm" label="Confirm my email" onPress={() => void confirm()} loading={busy} />
          </>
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
