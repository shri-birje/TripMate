import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { confirmationRoute, countsInBalances, effectiveStatusNote, eventLines, methodLabel, whenLabel, type Repayment, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useRepaymentEvents, useRepayments, useReversals } from './repaymentApi';
import { RepaymentActionBar } from './RepaymentActionBar';
import { KeyValue, PaymentDirection, RepaymentStatusChip, WRAPS, useNameOf } from './RepaymentParts';
import { ReversalPanel } from './ReversalPanel';

/** One repayment: what it is, who did what (the person who acted AND the person they acted for), the actions, corrections and its history. */
export function RepaymentDetail({ details, repaymentId, returnFilter = 'pending' }: { details: TripDetails; repaymentId: string; returnFilter?: string }) {
  const { trip } = details;
  const router = useRouter();
  const { colors } = useTheme();
  const name = useNameOf(details);
  const repayments = useRepayments(trip.id);
  const reversals = useReversals(trip.id);
  const events = useRepaymentEvents(trip.id, repaymentId);
  const [notice, setNotice] = useState<string | null>(null);
  const back = () => router.replace(`/trips/${trip.id}/expenses?tab=repayments&status=${returnFilter}`);

  if (repayments.isPending || reversals.isPending) {
    return (
      <AppText tone="secondary" testID="repayment-loading">
        Loading the payment…
      </AppText>
    );
  }
  const failed = repayments.error ?? reversals.error;
  if (!repayments.data || !reversals.data) {
    return (
      <Card>
        <Banner kind="error" testID="repayment-error">
          {failed?.message ?? 'This payment could not be loaded.'}
        </Banner>
        <Button
          testID="repayment-retry"
          label="Try again"
          variant="secondary"
          onPress={() => {
            void repayments.refetch();
            void reversals.refetch();
          }}
          loading={repayments.isFetching || reversals.isFetching}
        />
      </Card>
    );
  }
  const r: Repayment | undefined = repayments.data.find((x) => x.id === repaymentId.toLowerCase());
  if (!r) {
    return (
      <Card>
        <AppText variant="heading" testID="repayment-missing">
          Payment not found
        </AppText>
        <AppText tone="secondary">That payment is no longer there, or you can&apos;t see it.</AppText>
        <Button testID="repayment-back" label="Back to repayments" variant="secondary" onPress={back} />
      </Card>
    );
  }

  const money = formatMoney(r.amountMinor, trip.currency);
  const effect = effectiveStatusNote(r, reversals.data);
  const counts = countsInBalances(r, reversals.data);
  const recordedProxy = r.createdBy !== r.fromMemberId;
  const decidedProxy = r.decidedBy !== null && r.decidedBy !== (r.status === 'cancelled' ? r.fromMemberId : r.toMemberId);
  const decisionVerb = r.status === 'confirmed' ? 'Confirmed' : r.status === 'rejected' ? 'Rejected' : 'Cancelled';
  const decisionFor = r.status === 'cancelled' ? r.fromMemberId : r.toMemberId;
  const lines = events.data ? eventLines(events.data, name) : null;
  const route = confirmationRoute(details, { from: r.fromMemberId, to: r.toMemberId, createdBy: r.createdBy });

  return (
    <>
      {notice && (
        <Banner kind="success" testID="repayment-notice">
          {notice}
        </Banner>
      )}
      <Card tone="strong" testID={`repayment-detail-${r.id}`}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', columnGap: spacing.md, rowGap: spacing.xs }}>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0, gap: 6 }}>
            <PaymentDirection from={name(r.fromMemberId)} to={name(r.toMemberId)} testID="repayment-detail-direction" />
            <RepaymentStatusChip status={r.status} onRow testID="repayment-detail-status" />
          </View>
          <AppText variant="title" testID="repayment-detail-amount" style={[{ fontSize: 26, lineHeight: 32 }, WRAPS]}>
            {money}
          </AppText>
        </View>

        <View style={{ gap: 6 }}>
          <KeyValue label="How" value={methodLabel(r.method)} testID="repayment-detail-method" />
          <KeyValue
            label="Recorded"
            value={`${whenLabel(r.createdAt)} by ${name(r.createdBy)}${recordedProxy ? `, for ${name(r.fromMemberId)}` : ''}`}
            testID="repayment-detail-recorded"
          />
          {r.note && <KeyValue label="Note" value={r.note} testID="repayment-detail-note" />}
          {r.decidedBy && r.decidedAt && (
            <KeyValue label={decisionVerb} value={`${whenLabel(r.decidedAt)} by ${name(r.decidedBy)}${decidedProxy ? `, for ${name(decisionFor)}` : ''}`} testID="repayment-detail-decided" />
          )}
          {r.decisionNote && <KeyValue label="Reason" value={r.decisionNote} testID="repayment-detail-decision-note" />}
        </View>

        <View style={{ padding: spacing.sm + 2, borderRadius: radius.md, backgroundColor: colors.surface, alignSelf: 'stretch', maxWidth: '100%' }}>
          <AppText variant="small" tone={counts ? 'ok' : 'secondary'} style={{ fontWeight: '600' }} testID="repayment-detail-effect">
            {counts ? 'Counts in the balances.' : r.status === 'pending' ? "Doesn't count in the balances yet. It counts once it is confirmed." : "Doesn't count in the balances."}
          </AppText>
          {effect && (
            <AppText variant="small" tone="secondary" testID="repayment-detail-effect-note">
              {effect}
            </AppText>
          )}
        </View>

        {route.kind === 'none' && r.status === 'pending' && (
          <Banner kind="info" testID="repayment-route-note">
            {route.message ?? ''}
          </Banner>
        )}
        <RepaymentActionBar details={details} repayment={r} onDone={setNotice} />
        {trip.status === 'archived' && (
          <AppText variant="small" tone="secondary" testID="repayment-archived-note">
            This trip is archived. Payments already waiting can still be answered, but new payments, reminders and correction requests can&apos;t be started.
          </AppText>
        )}
      </Card>

      <ReversalPanel details={details} repayment={r} reversals={reversals.data} events={events.data ?? []} onDone={setNotice} nowMs={Date.now()} />

      <Card testID="repayment-history">
        <AppText variant="heading">History</AppText>
        {events.isPending && (
          <AppText tone="secondary" testID="repayment-history-loading">
            Loading the history…
          </AppText>
        )}
        {events.error && !events.data && (
          <View style={{ gap: spacing.sm }}>
            <Banner kind="error" testID="repayment-history-error">
              {events.error.message}
            </Banner>
            <Button testID="repayment-history-retry" label="Try again" variant="secondary" onPress={() => void events.refetch()} loading={events.isFetching} />
          </View>
        )}
        {lines && lines.length === 0 && (
          <AppText tone="secondary" testID="repayment-history-empty">
            No history yet.
          </AppText>
        )}
        {lines && lines.length > 0 && (
          <View style={{ gap: spacing.sm }} testID="repayment-history-list">
            {lines.map((l, i) => (
              <View key={`${l.at}-${i}`} testID={`repayment-event-${i}`} style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View aria-hidden style={{ width: 10, height: 10, borderRadius: 5, marginTop: 6, backgroundColor: colors.primaryText }} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <AppText testID={`repayment-event-text-${i}`} style={WRAPS}>{l.text}</AppText>
                  {l.onBehalfOf && (
                    <AppText variant="small" tone="secondary" testID={`repayment-event-proxy-${i}`}>
                      {`Done for ${l.onBehalfOf}, who has no account`}
                    </AppText>
                  )}
                  {l.reason && (
                    <AppText variant="small" tone="secondary" testID={`repayment-event-reason-${i}`}>
                      {`“${l.reason}”`}
                    </AppText>
                  )}
                  <AppText variant="small" tone="secondary">
                    {whenLabel(l.at)}
                  </AppText>
                </View>
              </View>
            ))}
          </View>
        )}
      </Card>
    </>
  );
}
