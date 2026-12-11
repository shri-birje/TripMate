import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { OWNER_ATTESTED_LABEL, OWNER_ATTESTED_NOTE, REVERSAL_REASON_MAX, canOwnerAttest, pendingNextStep, countsInBalances, isOwnerAttested, newReversalId, effectiveStatusNote, eventLines, methodLabel, whenLabel, type Repayment, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useRepaymentEvents, useRepayments, useReverseAttestedRepayment, useReversals } from './repaymentApi';
import { useTripKind } from './tripKindApi';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { TextField } from '../../components/TextField';
import { useUserId } from '../auth/AuthProvider';
import { RepaymentActionBar } from './RepaymentActionBar';
import { KeyValue, PaymentDirection, RepaymentStatusChip, WRAPS, useNameOf } from './RepaymentParts';
import { ReversalPanel } from './ReversalPanel';
import { SkeletonGroup, SkeletonText } from '../../components/Skeleton';
import { CardSkeleton } from '../../components/skeletons';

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
  const userId = useUserId();
  const { collaborated } = useTripKind(details);
  const undo = useReverseAttestedRepayment(trip.id);
  const [undoOpen, setUndoOpen] = useState(false);
  const [undoReason, setUndoReason] = useState('');
  const [undoError, setUndoError] = useState<string | null>(null);
  const undoId = useRef(newReversalId()); // ONE id per undo, reused on every retry
  const back = () => router.replace(`/trips/${trip.id}/expenses?tab=repayments&status=${returnFilter}`);

  if (repayments.isPending || reversals.isPending) {
    return (
      <CardSkeleton testID="repayment-loading" label="Loading the payment" lines={4} />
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
  const attested = isOwnerAttested(r);
  const reversed = reversals.data.some((v) => v.repaymentId === r.id && v.status === 'applied');
  const hasReversal = reversals.data.some((v) => v.repaymentId === r.id && (v.status === 'applied' || v.status === 'requested' || v.status === 'override_proposed'));
  const canUndo = attested && r.status === 'confirmed' && !hasReversal && canOwnerAttest(details, userId, collaborated);
  function doUndo() {
    const reason = undoReason.trim();
    if (reason === '') return setUndoError('Please say why, in a few words.');
    setUndoError(null);
    undo.mutate(
      { reversalId: undoId.current, repaymentId: r!.id, reason },
      {
        onSuccess: () => {
          setUndoOpen(false);
          setUndoReason('');
          undoId.current = newReversalId();
          setNotice('Undone. It no longer counts in the balances. The original stays in the history.');
        },
        onError: (e) => {
          setUndoError(e.message);
          if (e.kind === 'taken') undoId.current = newReversalId();
        },
      },
    );
  }
  const next = pendingNextStep(details, userId, r);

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
            {reversed && (
              <AppText variant="small" tone="secondary" style={[{ fontWeight: '700' }, WRAPS]} testID="repayment-detail-reversed">
                Reversed: no longer counts in the balances
              </AppText>
            )}
            {attested && (
              <AppText variant="small" tone="brand" style={[{ fontWeight: '700' }, WRAPS]} testID="repayment-detail-attested">
                {OWNER_ATTESTED_LABEL}
              </AppText>
            )}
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

        <View style={{ gap: 2, paddingTop: spacing.sm + 2, borderTopWidth: 1, borderTopColor: colors.border, alignSelf: 'stretch', maxWidth: '100%' }}>
          <AppText variant="small" tone={counts ? 'ok' : 'secondary'} style={{ fontWeight: '600' }} testID="repayment-detail-effect">
            {counts ? 'Counts in the balances.' : r.status === 'pending' ? "Doesn't count in the balances yet. It counts once it is confirmed." : "Doesn't count in the balances."}
          </AppText>
          <AppText variant="small" tone="secondary" testID="repayment-detail-outside">
            TripMate only records this payment. The money itself moved outside TripMate; TripMate does not transfer or process payments.
          </AppText>
          {effect && (
            <AppText variant="small" tone="secondary" testID="repayment-detail-effect-note">
              {effect}
            </AppText>
          )}
        </View>

        {next && next.kind !== 'you_decide' && (
          <View style={{ gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface2 }} testID="repayment-next-step">
            <AppText style={[{ fontWeight: '700' }, WRAPS]} testID="repayment-next-headline">
              {next.headline}
            </AppText>
            <AppText variant="small" tone="secondary" style={WRAPS} testID="repayment-next-detail">
              {next.detail}
            </AppText>
            {next.steps.map((st, i) => (
              <AppText key={i} variant="small" style={WRAPS} testID={`repayment-next-step-${i}`}>
                {`${i + 1}. ${st}`}
              </AppText>
            ))}
            {next.showMembersLink && <Button testID="repayment-next-members" label="Open Members" variant="secondary" size="sm" onPress={() => router.push(`/trips/${trip.id}?tab=members`)} />}
          </View>
        )}
        {attested && (
          <AppText variant="small" tone="secondary" style={WRAPS} testID="repayment-detail-attested-note">
            {OWNER_ATTESTED_NOTE}
          </AppText>
        )}
        {canUndo && (
          <Button testID="repayment-undo" label="Undo this settlement" variant="secondary" onPress={() => setUndoOpen(true)} />
        )}
        <RepaymentActionBar details={details} repayment={r} onDone={setNotice} />
        {trip.status === 'archived' && (
          <AppText variant="small" tone="secondary" testID="repayment-archived-note">
            This trip is archived. Payments already waiting can still be answered, but new payments and reminders can&apos;t be started.
          </AppText>
        )}
      </Card>

      <ReversalPanel details={details} repayment={r} reversals={reversals.data} events={events.data ?? []} onDone={setNotice} nowMs={Date.now()} />
      <ConfirmDialog
        animated={false}
        visible={undoOpen}
        title="Undo this settlement?"
        message="It will stop counting in the balances. The original stays in the history as recorded by the trip owner. You can record a new one if you need to."
        confirmLabel="Undo it"
        cancelLabel="Keep it"
        busy={undo.isPending}
        error={undoError}
        onConfirm={doUndo}
        onCancel={() => (setUndoOpen(false), setUndoError(null))}
      >
        <TextField testID="repayment-undo-reason" label="Why?" value={undoReason} onChangeText={setUndoReason} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" />
      </ConfirmDialog>

      <Card testID="repayment-history">
        <AppText variant="heading">History</AppText>
        {events.isPending && (
          <SkeletonGroup testID="repayment-history-loading" label="Loading the history">
            <SkeletonText lines={3} />
          </SkeletonGroup>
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
