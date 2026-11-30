import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  OVERRIDE_REASON_MIN,
  OVERRIDE_WAIT_DAYS,
  REVERSAL_REASON_MAX,
  isOpenReversal,
  newReversalId,
  overrideEvidence,
  reversalActions,
  reversalCounterparty,
  reversalRequestState,
  reversalsOf,
  whenLabel,
  type Repayment,
  type RepaymentEvent,
  type RepaymentReversal,
  type ReversalRequestOption,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { SegmentedControl } from '../../components/SegmentedControl';
import { SurfaceContext } from '../../components/Surface';
import { TextField } from '../../components/TextField';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useDecideOverride, useProposeOverride, useRemindReversal, useRequestReversal, useRespondToReversal, useWithdrawReversal } from './repaymentApi';
import { KeyValue, ReversalStatusChip, WRAPS, useNameOf } from './RepaymentParts';
import { Collapsible } from './Collapsible';
import { useGuardedAction } from './useGuardedAction';

type Dialog = 'acknowledge' | 'decline' | 'withdraw' | 'propose' | 'approve' | 'refuse';

const CANT_REQUEST: Record<string, string> = {
  not_confirmed: 'A correction can only be requested for a confirmed payment.',
  archived: 'This trip is archived, so a new correction request can\'t be started.',
  already_open: 'A correction is already open for this payment.',
  already_applied: 'This payment has already been corrected.',
};

/**
 * Corrections of a CONFIRMED payment (ADR-066, D13). A confirmed payment is never edited or deleted: a correction is a separate request that
 * the other person must agree to. Nothing changes in any balance until it is agreed (or, for an unanswered request, until a second admin
 * who took no part approves an override after 14 days and two reminders). The database applies every rule; this shows the options.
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
  const userId = useUserId();
  const name = useNameOf(details);
  const ctx = { details, userId };
  const mine = reversalsOf(r.id, reversals);
  const request = reversalRequestState(ctx, r, reversals, events);
  const [showClosed, setShowClosed] = useState(false);
  // Shown now: anything still open, and the correction that was APPLIED (it explains why the payment no longer counts). Everything else that is closed goes under "Earlier corrections".
  const active = mine.filter((v) => isOpenReversal(v) || v.status === 'applied');
  const closed = mine.filter((v) => !isOpenReversal(v) && v.status !== 'applied');
  if (r.status !== 'confirmed' && mine.length === 0) return null;

  return (
    <SurfaceContext.Provider value="surface">
      <View style={{ gap: spacing.md, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surface, alignSelf: 'stretch', maxWidth: '100%' }} testID="reversal-panel">
        <View style={{ gap: 2 }}>
          <AppText variant="heading">Corrections</AppText>
          <AppText variant="small" tone="secondary" testID="reversal-explainer">
            A confirmed payment is never edited or deleted. If it was wrong, ask for a correction. The original repayment continues to count until the correction is applied, which happens when the other person agrees. Nothing changes in the balances before then.
          </AppText>
        </View>

        {request.can ? (
          <RequestForm details={details} repayment={r} options={request.options} onDone={onDone} />
        ) : (
          r.status === 'confirmed' && mine.length === 0 && <AppText variant="small" tone="secondary" testID="reversal-cannot">{request.reason === 'not_a_party' ? 'Only the two people in this payment can ask for a correction.' : CANT_REQUEST[request.reason]}</AppText>
        )}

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
function RequestForm({ details, repayment: r, options, onDone }: { details: TripDetails; repayment: Repayment; options: ReversalRequestOption[]; onDone?: ((m: string) => void) | undefined }) {
  const tripId = details.trip.id;
  const name = useNameOf(details);
  const create = useRequestReversal(tripId);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [forIndex, setForIndex] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const reversalId = useRef(newReversalId()); // ONE id for this request, reused on every retry
  const busy = useRef(false);
  const chosen = options[Number(forIndex)] ?? options[0]!;
  const proxyFor = chosen.requestedFor;

  function submit() {
    if (busy.current) return;
    const text = reason.trim();
    if (text === '') return setError('Please say what was wrong, in a few words.');
    if (text.length > REVERSAL_REASON_MAX) return setError(`The reason can be at most ${REVERSAL_REASON_MAX} characters.`);
    setError(null);
    busy.current = true;
    // The promise form, not per-call callbacks: once the request is saved the lists refresh, this form is replaced by the open request and
    // unmounts, and React Query does not run per-call callbacks for an unmounted component. The promise still resolves, and `onDone`
    // belongs to the parent, which stays on screen.
    create
      .mutateAsync({ reversalId: reversalId.current, repaymentId: r.id, reason: text, requestedFor: proxyFor })
      .then(() => {
        busy.current = false;
        setOpen(false);
        setReason('');
        reversalId.current = newReversalId();
        onDone?.('Correction requested. Nothing changes until the other person agrees.');
      })
      .catch((e: { kind?: string; message?: string }) => {
        busy.current = false;
        setError(e.message ?? 'Something went wrong. Please try again.');
        if (e.kind === 'taken') reversalId.current = newReversalId(); // that id belongs to a different request: the next try starts fresh
      });
  }

  if (!open) return <Button testID="reversal-open" label="Request a correction" variant="secondary" onPress={() => setOpen(true)} />;
  return (
    <View style={{ gap: spacing.sm }} testID="reversal-form">
      {options.length > 1 && (
        <View style={{ gap: spacing.xs }}>
          <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
            Asking on behalf of
          </AppText>
          <SegmentedControl label="Asking on behalf of" testIDPrefix="reversal-for" options={options.map((o, i) => ({ value: String(i), label: name(o.memberId) }))} value={forIndex} onChange={setForIndex} />
        </View>
      )}
      {proxyFor && (
        <AppText variant="small" tone="secondary" testID="reversal-proxy-note">
          {`You are asking on behalf of ${name(proxyFor)}, who has no account. The request will show you as the person who asked and ${name(proxyFor)} as the person it is for.`}
        </AppText>
      )}
      <TextField testID="reversal-reason" label="What was wrong?" value={reason} onChangeText={setReason} error={error ?? undefined} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" helper="Keep it short and don't include private details." />
      <AppText variant="small" tone="secondary">{`${reason.length}/${REVERSAL_REASON_MAX}`}</AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
          <Button testID="reversal-send" label="Send request" loading={create.isPending} onPress={submit} />
        </View>
        <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
          <Button testID="reversal-cancel-form" label="Not now" variant="secondary" disabled={create.isPending} onPress={() => (setOpen(false), setError(null))} />
        </View>
      </View>
    </View>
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
  const remind = useRemindReversal(tripId);
  const propose = useProposeOverride(tripId);
  const decide = useDecideOverride(tripId);
  const action = useGuardedAction(onDone);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [note, setNote] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  const open = isOpenReversal(v);
  const a = reversalActions({ details, userId }, r, v, all, events, nowMs);
  const evidence = overrideEvidence(v, events, nowMs);
  const counterparty = reversalCounterparty(r, v);
  const ref = { reversalId: v.id, expectedVersion: v.version };
  const close = () => (setDialog(null), setNote(''), setReasonError(null));
  const trimmedNote = note.trim() === '' ? null : note.trim();
  const proxyRequest = v.requestedBy !== v.requestedFor;
  const busy = respond.isPending || withdraw.isPending || remind.isPending || propose.isPending || decide.isPending;

  const row = (label: string, value: string, id: string) => <KeyValue label={label} value={value} testID={id} labelBasis={96} />;

  function proposeNow() {
    const text = overrideReason.trim();
    if (text.length < OVERRIDE_REASON_MIN) return setReasonError(`Please give a reason of at least ${OVERRIDE_REASON_MIN} characters.`);
    action.run((cb) => propose.mutate({ ...ref, reason: text }, cb), 'Override proposed. A second admin now has to approve or refuse it.', () => (close(), setOverrideReason('')));
  }

  return (
    <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface2, alignSelf: 'stretch', maxWidth: '100%' }} testID={`reversal-${v.id}`}>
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
              : 'Waiting for a second admin, who took no part, to approve or refuse. Until then nothing changes and the payment keeps counting. The other person can still agree or decline.'}
          </AppText>
        </View>
      )}

      {v.status === 'requested' && (
        <View style={{ gap: 4 }} testID={`evidence-${v.id}`}>
          <AppText variant="small" style={{ fontWeight: '700' }}>
            If there is no answer
          </AppText>
          <AppText variant="small" tone="secondary" testID={`evidence-wait-${v.id}`}>
            {evidence.waitMet
              ? `Open for ${evidence.daysOpen} days: the ${OVERRIDE_WAIT_DAYS}-day wait is over.`
              : `Open for ${evidence.daysOpen} of ${OVERRIDE_WAIT_DAYS} days. An admin override can only be proposed after ${OVERRIDE_WAIT_DAYS} days${evidence.waitEndsAt ? ` (${whenLabel(evidence.waitEndsAt)})` : ''}.`}
          </AppText>
          <AppText variant="small" tone="secondary" testID={`evidence-reminders-${v.id}`}>
            {evidence.reminders.length === 0
              ? 'No reminders sent yet. An override needs two: the first after day 7 and the second at least 24 hours later.'
              : `Reminders sent: ${evidence.reminders.map((t) => whenLabel(t)).join(' and ')}.${evidence.remindersMet ? ' Enough for an override.' : ' An override needs two, the first after day 7 and the second at least 24 hours later.'}`}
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
          {a.canRemind && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button
                testID={`reversal-remind-${v.id}`}
                label="Send a reminder"
                variant="secondary"
                loading={remind.isPending}
                onPress={() => action.run((cb) => remind.mutate({ reversalId: v.id }, cb), 'Reminder recorded.', () => {})}
              />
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
      {a.remindAgainAt && (
        <AppText variant="small" tone="secondary" testID={`reversal-remind-wait-${v.id}`}>
          {`A reminder was sent recently. The next one can be sent after ${whenLabel(a.remindAgainAt)}.`}
        </AppText>
      )}

      {open && v.status === 'requested' && (a.canPropose || a.proposeBlocked) && (
        <View style={{ gap: spacing.sm, paddingTop: spacing.xs }} testID={`override-section-${v.id}`}>
          <AppText variant="small" style={{ fontWeight: '700' }}>
            Admin override (exceptional)
          </AppText>
          {a.proposeBlocked === 'wait' && <AppText variant="small" tone="secondary" testID={`override-blocked-${v.id}`}>{`An override is not available yet: the request has to be open for ${OVERRIDE_WAIT_DAYS} days.`}</AppText>}
          {a.proposeBlocked === 'reminders' && <AppText variant="small" tone="secondary" testID={`override-blocked-${v.id}`}>An override is not available yet: the requester has to send two reminders first.</AppText>}
          {a.proposeBlocked === 'counterparty_guest' && <AppText variant="small" tone="secondary" testID={`override-blocked-${v.id}`}>An override is only for people with an account. For a guest, another admin who took no part answers on their behalf.</AppText>}
          {a.canPropose && (
            <>
              <TextField testID={`override-reason-input-${v.id}`} label="Why is an override needed?" value={overrideReason} onChangeText={setOverrideReason} error={reasonError ?? undefined} maxLength={REVERSAL_REASON_MAX} autoCapitalize="sentences" helper={`At least ${OVERRIDE_REASON_MIN} characters. The only reason available is that the other person has not responded.`} />
              <Button testID={`override-propose-${v.id}`} label="Propose override" variant="secondary" disabled={busy} onPress={() => (overrideReason.trim().length < OVERRIDE_REASON_MIN ? setReasonError(`Please give a reason of at least ${OVERRIDE_REASON_MIN} characters.`) : setDialog('propose'))} />
            </>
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
        visible={dialog === 'propose'}
        title="Propose an admin override?"
        message="You are saying the other person has not responded for 14 days despite reminders. A second admin who took no part must approve it before anything changes. The other person can still agree or decline in the meantime."
        confirmLabel="Propose override"
        busy={propose.isPending}
        error={action.dialogError}
        onConfirm={proposeNow}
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
