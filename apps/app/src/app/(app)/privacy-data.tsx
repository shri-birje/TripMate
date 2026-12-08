import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { InfoLink } from '../../components/InfoLink';
import { Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthProvider';
import { runDataExport } from '../../features/privacy/dataExportApi';
import { useMyAvatarPath } from '../../features/profile/avatarApi';
import { useProfile } from '../../features/profile/profileApi';
import { supabase } from '../../lib/supabase';
import { spacing } from '../../theme/tokens';

interface Agreement {
  kind: string;
  version: string;
  acceptedAt: string;
}

/** Reads the person's own agreement and consent records (they can only ever read their own). A database without the tables gives empty lists. */
async function readMyRecords(): Promise<{ agreements: Agreement[] }> {
  const c = supabase as unknown as { from(t: string): { select(c: string): PromiseLike<{ data: Record<string, unknown>[] | null; error: { code?: string; message?: string } | null }> } } | null;
  if (!c) throw new Error('offline');
  const a = await c.from('legal_acceptances').select('kind, version, accepted_at');
  const missing = (e: { code?: string } | null) => e?.code === 'PGRST205' || e?.code === '42P01';
  if (a.error && !missing(a.error)) throw new Error('read failed');
  const agreements = (a.data ?? []).map((r) => ({ kind: String(r.kind), version: String(r.version), acceptedAt: String(r.accepted_at) }));
  return { agreements };
}

const KIND_LABEL: Record<string, string> = { terms: 'Terms of service', privacy: 'Privacy notice' };

/**
 * Privacy and data: where a person sees what TripMate holds about them, corrects it, downloads it, and reads their rights. Every control here does something
 * real. Account deletion and consent management are deferred (docs/ACCOUNT_DELETION_ARCHITECTURE.md) and deliberately NOT shown as controls.
 */
export default function PrivacyDataScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { state } = useAuth();
  const { data: profile } = useProfile();
  const avatar = useMyAvatarPath();
  const records = useQuery({ queryKey: ['my-legal-records', state.status === 'signedIn' ? state.userId : null], queryFn: readMyRecords, enabled: state.status === 'signedIn', staleTime: 30_000, retry: false });
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (state.status !== 'signedIn') return null;
  const email = state.email;

  async function download() {
    if (exporting || !profile || state.status !== 'signedIn') return;
    setExporting(true);
    setExportMsg(null);
    const r = await runDataExport(queryClient, state.userId, { email, displayName: profile.displayName, upiId: profile.upiId, preferredCurrency: profile.preferredCurrency, hasProfilePhoto: avatar.data != null });
    setExporting(false);
    setExportMsg(r.ok ? { ok: true, text: `Your data (${r.trips} ${r.trips === 1 ? 'trip' : 'trips'}) is ready. It was not sent anywhere by TripMate.` } : { ok: false, text: r.message });
  }

  return (
    <Screen>
      <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
        <AppText variant="title" testID="privacy-title">
          Privacy and data
        </AppText>
        <AppText variant="small" tone="secondary">
          What TripMate holds about you, and what you can do about it.
        </AppText>
      </View>

      <Card testID="privacy-account">
        <AppText variant="heading">Your account information</AppText>
        <Row label="Name" value={profile?.displayName ?? '…'} testID="privacy-name" />
        <Row label="Email" value={email ?? 'Not available'} testID="privacy-email" />
        <Row label="UPI ID" value={profile?.upiId ?? 'None'} />
        <Row label="Profile photo" value={avatar.data ? 'Added' : 'None'} />
        <Button testID="privacy-correct" label="Correct my information" variant="secondary" onPress={() => router.push('/profile')} />
        <AppText variant="small" tone="secondary">
          Names, UPI ID, currency and photo can be changed on your Profile. Trips and expenses can be changed inside each trip.
        </AppText>
      </Card>

      <Card testID="privacy-download">
        <AppText variant="heading">Download my data</AppText>
        <AppText tone="secondary">
          A file with your account details, your trips, the shared expenses you can see, your own private expenses and budgets, your repayments and your agreements. It never includes other people’s private expenses or budgets, anyone’s email address or account identifiers.
        </AppText>
        {exportMsg && (
          <Banner kind={exportMsg.ok ? 'success' : 'error'} testID="privacy-download-result">
            {exportMsg.text}
          </Banner>
        )}
        <Button testID="privacy-download-button" label="Download my data" onPress={download} loading={exporting} disabled={!profile} />
        <AppText variant="small" tone="secondary">
          This is also how to see the personal data TripMate holds about you.
        </AppText>
      </Card>

      <Card testID="privacy-consent">
        <AppText variant="heading">Your agreements</AppText>
        {records.isPending && <AppText tone="secondary">Loading…</AppText>}
        {records.isError && (
          <View style={{ gap: spacing.sm }}>
            <Banner kind="error" testID="privacy-records-error">
              Your agreements could not be loaded.
            </Banner>
            <Button label="Try again" variant="secondary" onPress={() => void records.refetch()} />
          </View>
        )}
        {records.data && (
          <>
            {records.data.agreements.length === 0 ? (
              <AppText tone="secondary" testID="privacy-no-agreements">
                No agreement is recorded for this account yet.
              </AppText>
            ) : (
              records.data.agreements.map((a) => <Row key={a.kind + a.version} label={KIND_LABEL[a.kind] ?? a.kind} value={`version ${a.version}, ${new Date(a.acceptedAt).toLocaleDateString()}`} />)
            )}
            <AppText variant="small" tone="secondary">
              The terms and privacy notice are needed to run your account.
            </AppText>
          </>
        )}
      </Card>

      <Card testID="privacy-rights">
        <AppText variant="heading">Read more</AppText>
        <InfoLink page="privacy" label="Privacy Policy" testID="privacy-policy-link">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            Privacy Policy
          </AppText>
        </InfoLink>
      </Card>
    </Screen>
  );
}

function Row({ label, value, testID }: { label: string; value: string; testID?: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
      <AppText tone="secondary">{label}</AppText>
      <AppText testID={testID} style={{ flex: 1, textAlign: 'right', fontWeight: '600' }}>
        {value}
      </AppText>
    </View>
  );
}
