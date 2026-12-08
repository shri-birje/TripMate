import { useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  REVERSAL_REASON_MAX,
  isOpenReversal,
  reversalActions,
  reversalCounterparty,
  reversalsOf,
  whenLabel,
  type Repayment,
  type RepaymentEvent,
  type RepaymentReversal,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { SurfaceContext } from '../../components/Surface';
import { TextField } from '../../components/TextField';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useDecideOverride, useRespondToReversal, useWithdrawReversal } from './repaymentApi';
import { KeyValue, ReversalStatusChip, WRAPS, useNameOf } from './RepaymentParts';
import { Collapsible } from './Collapsible';
import { useGuardedAction } from './useGuardedAction';

type Dialog = 'acknowledge' | 'decline' | 'withdraw' | 'approve' | 'refuse';

/**
 * Corrections that ALREADY EXIST on a payment (ADR-066, D13). Starting a new correction is not offered in the ordinary interface (deferred;
 * the backend capability stays). What is shown here: open requests with the controls to resolve them (agree, decline, withdraw, and answer an
 * already-proposed admin override), the applied correction that explains why the payment no longer counts, and earlier closed ones. The
 * database applies every rule; this shows the options. Renders nothing for a payment with no corrections.
 */
export function ReversalPanel({
  details,
  repayment: r,
  reversals,
  events,
  onDone,
  nowMs,
}: {
  details: TripDetails;
  repayment: Repayment;
  reversals: readonly RepaymentReversal[];
  events: readonly RepaymentEvent[];
  onDone?: (message: string) => void;
  nowMs: number;
}) {
  const { colors } = useTheme();
  const name = useNameOf(details);
  const mine = reversalsOf(r.id, reversals);
  const [showClosed, setShowClosed] = useState(false);
  // Shown now: anything still open, and the correction that was APPLIED (it explains why the payment no longer counts). Everything else that is closed goes under "Earlier corrections".
  const active = mine.filter((v) => isOpenReversal(v) || v.status === 'applied');
  const closed = mine.filter((v) => !isOpenReversal(v) && v.status !== 'applied');
  if (mine.length === 0) return null;

  return (
    <SurfaceContext.Provider value="surface">
      <View style={{ gap: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, alignSelf: 'stretch', maxWidth: '100%' }} testID="reversal-panel">
        <View style={{ gap: 2 }}>
          <AppText variant="heading">Corrections</AppText>
          <AppText variant="small" tone="secondary" testID="reversal-explainer">
            A confirmed payment is never edited or deleted. The original repayment continues to count until the correction is applied. Nothing changes in the balances before then.
          </AppText>
        </View>

        {active.map((v) => (
          <ReversalCard key={v.id} details={details} repayment={r} reversal={v} all={reversals} events={events} nowMs={nowMs} onDone={onDone} name={name} />
        ))}
        {closed.length > 0 && (
          <View style={{ gap: spacing.sm }} testID="reversal-history">
            <Pressable
              testID="reversal-history-toggle"
              onPress={() => setShowClosed((v) => !v)}
              role="button"
              aria-expanded={showClosed}
              aria-label={`Closed corrections, ${closed.length}. ${showClosed ? 'Hide' : 'Show'}`}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <AppText variant="small" tone="secondary" style={{ fontWeight: '700' }}>
                {`${showClosed ? '▾' : '▸'} Earlier corrections (${closed.length})`}
              </AppText>
            </Pressable>
            <Collapsible open={showClosed}>
              <View style={{ gap: spacing.sm }} testID="reversal-history-list">
                {closed.map((v) => (
                  <ReversalCard key={v.id} details={details} repayment={r} reversal={v} all={reversals} events={events} nowMs={nowMs} onDone={onDone} name={name} />
                ))}
              </View>
            </Collapsible>
          </View>
        )}
      </View>
    </SurfaceContext.Provider>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
function ReversalCard({
  details,
  repayment: r,
  reversal: v,
  all,
  events,
  nowMs,
  onDone,
  name,
}: {
  details: TripDetails;
  repayment: Repayment;
  reversal: RepaymentReversal;
  all: readonly RepaymentReversal[];
  events: readonly RepaymentEvent[];
  nowMs: number;
  onDone?: ((m: string) => void) | undefined;
  name: (id: string) => string;
}) {
  const { colors } = useTheme();
  const userId = useUserId();
  const tripId = details.trip.id;
  const respond = useRespondToReversal(tripId);
  const withdraw = useWithdrawReversal(tripId);
  const decide = useDecideOverride(tripId);
  const action = useGuardedAction(onDone);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [note, setNote] = useState('');

  const open = isOpenReversal(v);
  const a = reversalActions({ details, userId }, r, v, all, events, nowMs);
  const counterparty = reversalCounterparty(r, v);
  const ref = { reversalId: v.id, expectedVersion: v.version };
  const close = () => (setDialog(null), setNote(''));
  const trimmedNote = note.trim() === '' ? null : note.trim();
  const proxyRequest = v.requestedBy !== v.requestedFor;
  const busy = respond.isPending || withdraw.isPending || decide.isPending;

  const row = (label: string, value: string, id: string) => <KeyValue label={label} value={value} testID={id} labelBasis={96} />;

  return (
    <View style={{ gap: spacing.sm, paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, alignSelf: 'stretch', maxWidth: '100%' }} testID={`reversal-${v.id}`}>
      <View style={{ gap: spacing.xs, alignItems: 'flex-start' }}>
        <ReversalStatusChip status={v.status} onRow={false} testID={`reversal-status-${v.id}`} />
        <AppText variant="small" tone="secondary" style={WRAPS} testID={`reversal-when-${v.id}`}>{`Asked ${whenLabel(v.requestedAt)}`}</AppText>
      </View>
      {row('Asked by', proxyRequest ? `${name(v.requestedBy)}, for ${name(v.requestedFor)}` : name(v.requestedBy), `reversal-asked-${v.id}`)}
      {row('Waiting for', name(counterparty), `reversal-counterparty-${v.id}`)}
      {row('Reason', v.reason, `reversal-reason-text-${v.id}`)}
      {v.status === 'applied' && v.decidedBy && row(v.isOverride ? 'Applied by' : 'Agreed by', `${name(v.decidedBy)}${v.decidedAt ? `, ${whenLabel(v.decidedAt)}` : ''}${v.isOverride ? ' (admin override)' : ''}`, `reversal-decided-${v.id}`)}
      {(v.status === 'declined' || v.status === 'withdrawn' || v.status === 'override_refused') && v.decidedBy && row('Closed by', `${name(v.decidedBy)}${v.decidedAt ? `, ${whenLabel(v.decidedAt)}` : ''}`, `reversal-decided-${v.id}`)}
      {v.decisionNote && row('Note', v.decisionNote, `reversal-note-${v.id}`)}
      {v.status === 'applied' && (
        <AppText variant="small" tone="secondary" testID={`reversal-applied-note-${v.id}`}>
          The original payment is kept in the record, but it no longer counts in the balances.
        </AppText>
      )}
      {open && v.status === 'requested' && <AppText variant="small" tone="secondary" testID={`reversal-counts-note-${v.id}`}>The original repayment continues to count until the correction is applied.</AppText>}

      {v.status === 'override_proposed' && (
        <View style={{ gap: 4 }} testID={`override-info-${v.id}`}>
          {row('Override by', `${v.overrideProposedBy ? name(v.overrideProposedBy) : 'an admin'}${v.overrideProposedAt ? `, ${whenLabel(v.overrideProposedAt)}` : ''}`, `override-by-${v.id}`)}
          {v.overrideReason && row('Their reason', v.overrideReason, `override-reason-${v.id}`)}
          <AppText variant="small" tone="secondary" testID={`override-waiting-${v.id}`}>
            {a.canDecideOverride
              ? 'You can approve or refuse this. Approving applies the correction without the other person\'s agreement; the database checks the conditions again when you do.'
              : 'Waiting for an administrator who took no part. Until then nothing changes and the payment keeps counting.'}
          </AppText>
        </View>
      )}

      {pageErrorBanner(action.pageError?.message)}

      {open && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {a.canRespond && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID={`reversal-acknowledge-${v.id}`} label="Agree to the correction" disabled={busy} onPress={() => setDialog('acknowledge')} />
            </View>
          )}
          {a.canRespond && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID={`reversal-decline-${v.id}`} label="Decline" variant="secondary" disabled={busy} onPress={() => setDialog('decline')} />
            </View>
          )}
          {a.canWithdraw && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID={`reversal-withdraw-${v.id}`} label="Withdraw request" variant="secondary" disabled={busy} onPress={() => setDialog('withdraw')} />
            </View>
          )}
          {a.canDecideOverride && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID={`override-approve-${v.id}`} label="Approve override" disabled={busy} onPress={() => setDialog('approve')} />
            </View>
          )}
          {a.canDecideOverride && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID={`override-refuse-${v.id}`} label="Refuse override" variant="secondary" disabled={busy} onPress={() => setDialog('refuse')} />
            </View>
          )}
        </View>
      )}
      <ConfirmDialog
        animated={false}
        visible={dialog === 'acknowledge'}
        title="Agree to this correction?"
        message={`This payment of ${name(r.fromMemberId)} to ${name(r.toMemberId)} will stop counting in the balances${a.respondForMemberId ? `, and you are answering for ${name(a.respondForMemberId)}` : ''}. The original is kept in the record.`}
        confirmLabel="Agree to the correction"
        busy={respond.isPending}
        error={action.dialogError}
        onConfirm={() => action.run((cb) => respond.mutate({ ...ref, decision: 'acknowledge', note: null }, cb), 'Correction agreed. The payment no longer counts in the balances.', close)}
        onCancel={close}
      />
      <ConfirmDialog
        animated={false}
        visible={dialog === 'decline'}
        title="Decline this correction?"
        message="The payment keeps counting and nothing changes. The other person can ask again later."
        confirmLabel="Decline"
        busy={respond.isPending}
        error={action.dialogError}
        onConfirm={() => action.run((cb) => respond.mutate({ ...ref, decision: 'decline', note: trimmedNote }, cb), 'Correction declined. The payment still counts.', close)}
        onCancel={close}
      >
        <TextField testID="reversal-decline-note" label="Note (optional)" value={note} onChangeText={setNote} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" />
      </ConfirmDialog>
      <ConfirmDialog
        animated={false}
        visible={dialog === 'withdraw'}
        title="Withdraw this request?"
        message="The request will be closed and nothing changes. You can ask again later."
        confirmLabel="Withdraw request"
        cancelLabel="Keep it"
        busy={withdraw.isPending}
        error={action.dialogError}
        onConfirm={() => action.run((cb) => withdraw.mutate(ref, cb), 'Request withdrawn.', close)}
        onCancel={close}
      />
      <ConfirmDialog
        animated={false}
        visible={dialog === 'approve'}
        title="Approve this override?"
        message={`The payment of ${name(r.fromMemberId)} to ${name(r.toMemberId)} will stop counting in the balances without the other person's agreement. The database checks the conditions again now. The original is kept in the record.`}
        confirmLabel="Approve override"
        busy={decide.isPending}
        error={action.dialogError}
        onConfirm={() => action.run((cb) => decide.mutate({ ...ref, decision: 'approve', note: trimmedNote }, cb), 'Override approved. The payment no longer counts in the balances.', close)}
        onCancel={close}
      >
        <TextField testID="override-approve-note" label="Note (optional)" value={note} onChangeText={setNote} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" />
      </ConfirmDialog>
      <ConfirmDialog
        animated={false}
        visible={dialog === 'refuse'}
        title="Refuse this override?"
        message="The payment keeps counting. The other person can still agree or decline the original request."
        confirmLabel="Refuse override"
        busy={decide.isPending}
        error={action.dialogError}
        onConfirm={() => action.run((cb) => decide.mutate({ ...ref, decision: 'refuse', note: trimmedNote }, cb), 'Override refused. The payment still counts.', close)}
        onCancel={close}
      >
        <TextField testID="override-refuse-note" label="Note (optional)" value={note} onChangeText={setNote} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" />
      </ConfirmDialog>
    </View>
  );
}

function pageErrorBanner(message: string | undefined) {
  return message ? (
    <Banner kind="error" testID="reversal-action-error">
      {message}
    </Banner>
  ) : null;
}
