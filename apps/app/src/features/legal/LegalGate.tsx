import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Screen } from '../../components/Screen';
import { LoadingScreen } from '../../components/StatusScreens';
import { supabase } from '../../lib/supabase';
import { pendingConsent } from '../../lib/pendingConsent';
import { spacing } from '../../theme/tokens';
import { useAuth, useUserId } from '../auth/AuthProvider';
import { ConsentChecks, NO_CONSENT, requiredTicked, type ConsentValues } from './ConsentChecks';
import { acceptLegal, readLegalState, type LegalClient, type LegalState } from './legalService';

const client = supabase as unknown as LegalClient | null;
export const legalKey = (userId: string | null) => ['legal', userId] as const;

export function useLegalState() {
  const userId = useUserId();
  return useQuery<LegalState>({ queryKey: legalKey(userId), queryFn: () => readLegalState(client!), enabled: userId !== null && client !== null, staleTime: 5 * 60_000, retry: false });
}

/**
 * Stands between a signed-in person and the app until they have accepted the CURRENT terms and privacy notice. It applies to EVERY way of
 * signing in (email, Google, a link), because it sits after sign-in, not inside any one sign-in screen. The server enforces the same rule on
 * everything that creates data (migration #18); this screen is the explanation and the place to agree.
 *
 * - If the person ticked the boxes on the sign-up form for exactly the current versions, that is recorded once, without asking again.
 * - The Terms and Privacy pages stay readable from here.
 * - If the database does not have the legal tables yet (not installed), nothing is asked and nobody is locked out.
 * - If the check itself fails, the app stays closed with a Try again button; it never opens "just in case".
 */
export function LegalGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { signOut } = useAuth();
  const queryClient = useQueryClient();
  const userId = useUserId();
  const q = useLegalState();
  const [values, setValues] = useState<ConsentValues>(NO_CONSENT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoTried = useRef(false);

  const state = q.data;
  const state2 = state?.kind === 'ready' && !state.accepted ? state : null;

  async function record(source: 'signup' | 'gate', v: { terms: string; privacy: string }): Promise<boolean> {
    const r = await acceptLegal(client!, { termsVersion: v.terms, privacyVersion: v.privacy, source });
    if (!r.ok) {
      setError(r.message);
      if (r.stale) void queryClient.invalidateQueries({ queryKey: legalKey(userId) });
      return false;
    }
    pendingConsent.clear();
    await queryClient.invalidateQueries({ queryKey: legalKey(userId) });
    return true;
  }

  // what was ticked on the sign-up form is recorded once, for exactly the versions then shown
  useEffect(() => {
    if (!state2 || autoTried.current || !client) return;
    const pending = pendingConsent.peek({ terms: state2.termsVersion, privacy: state2.privacyVersion });
    if (!pending) return;
    autoTried.current = true;
    void record('signup', pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state2?.termsVersion, state2?.privacyVersion]);

  const onInfoPage = pathname.startsWith('/info/');
  const pass = !client || !userId || onInfoPage;

  // What stands in front of the app, if anything. The app's router is ALWAYS rendered underneath (hidden while something is in front), and the same
  // tree is used signed in and out, so signing in never remounts the router: a pending invitation redirect survives the legal check.
  let blocker: ReactNode = null;
  if (!pass) {
    if (q.isPending) {
      blocker = <LoadingScreen />;
    } else if (!state || state.kind === 'error') {
      blocker = (
        <Screen>
          <Card>
            <Banner kind="error" testID="legal-check-error">
              We could not check your agreement just now. Please try again.
            </Banner>
            <Button testID="legal-check-retry" label="Try again" onPress={() => void q.refetch()} loading={q.isFetching} />
            <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
          </Card>
        </Screen>
      );
    } else if (state.kind === 'ready' && !state.accepted) {
      blocker = (
        <Screen>
          <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
            <AppText variant="eyebrow" tone="accent">
              TripMate
            </AppText>
            <AppText variant="title" testID="legal-gate-title">
              Before you continue
            </AppText>
            <AppText tone="secondary">Please read and accept the terms and the privacy notice to use TripMate. Nothing is shared with anyone because of this.</AppText>
          </View>
          <Card>
            <ConsentChecks value={values} onChange={setValues} error={error ?? undefined} />
            <Button
              testID="legal-accept"
              label="Agree and continue"
              disabled={!requiredTicked(values)}
              loading={busy}
              onPress={async () => {
                if (busy || !requiredTicked(values)) return;
                setBusy(true);
                setError(null);
                await record('gate', { terms: state.termsVersion, privacy: state.privacyVersion });
                setBusy(false);
              }}
            />
            <Button testID="legal-signout" label="Sign out" variant="secondary" onPress={() => void signOut()} />
          </Card>
        </Screen>
      );
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, display: blocker ? 'none' : 'flex' }} aria-hidden={blocker ? true : undefined}>
        {children}
      </View>
      {blocker && <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>{blocker}</View>}
    </View>
  );
}
