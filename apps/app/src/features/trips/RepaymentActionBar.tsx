import { useState } from 'react';
import { View } from 'react-native';
import { REPAYMENT_NOTE_MAX, WHY_CONFIRM_NOTE, repaymentActions, type Repayment, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { TextField } from '../../components/TextField';
import { formatMoney } from '../../lib/format';
import { spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useCancelRepayment, useConfirmRepayment, useRejectRepayment } from './repaymentApi';
import { useNameOf } from './RepaymentParts';
import { useGuardedAction } from './useGuardedAction';

type Dialog = 'confirm' | 'reject' | 'cancel';

/**
 * The actions on a PENDING repayment: Confirm receipt and Reject (the receiver, or an admin for a guest receiver) and Cancel (the payer, the
 * recorder, or an admin for a repayment with a guest party). Which of these appear is a preview of ADR-066 (R1 to R3); the database decides.
 * Every action asks first, says who it is for when an admin acts for a guest, and refreshes the lists, balances and history afterwards.
 */
export function RepaymentActionBar({ details, repayment: r, onDone, compact = false }: { details: TripDetails; repayment: Repayment; onDone?: (message: string) => void; compact?: boolean }) {
  const userId = useUserId();
  const name = useNameOf(details);
  const tripId = details.trip.id;
  const confirm = useConfirmRepayment(tripId);
  const reject = useRejectRepayment(tripId);
  const cancel = useCancelRepayment(tripId);
  const busy = confirm.isPending || reject.isPending || cancel.isPending;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const action = useGuardedAction(onDone);
  const { pageError, dialogError } = action;
  const [reason, setReason] = useState('');

  const a = repaymentActions({ details, userId }, r);
  if (r.status !== 'pending' || (!a.canDecide && !a.canCancel)) return null;

  const money = formatMoney(r.amountMinor, details.trip.currency);
  const forName = a.decideForMemberId ? name(a.decideForMemberId) : null;
  const cancelFor = a.cancelForMemberId ? name(a.cancelForMemberId) : null;

  function close() {
    setDialog(null);
    setReason('');
  }

  const ref = { repaymentId: r.id, expectedVersion: r.version };
  const doConfirm = () => action.run((cb) => confirm.mutate(ref, cb), 'Payment confirmed. It now counts in the balances.', close);
  const doReject = () => action.run((cb) => reject.mutate({ ...ref, reason: reason.trim() === '' ? null : reason.trim() }, cb), 'Payment rejected. It does not change any balance.', close);
  const doCancel = () => action.run((cb) => cancel.mutate(ref, cb), 'Payment cancelled. It does not change any balance.', close);

  return (
    <View style={{ gap: spacing.sm }} testID={`repayment-actions-${r.id}`}>
      {!compact && a.canDecide && (
        <AppText variant="small" tone="secondary" testID="repayment-why-confirm">
          {WHY_CONFIRM_NOTE}
        </AppText>
      )}
      {forName && (
        <AppText variant="small" tone="secondary" testID={`repayment-proxy-note-${r.id}`}>
          {`You would be answering for ${forName}, who has no account.`}
        </AppText>
      )}
      {pageError && (
        <Banner kind="error" testID="repayment-action-error">
          {pageError.message}
        </Banner>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {a.canDecide && (
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
            <Button testID={`repayment-confirm-${r.id}`} label="Confirm receipt" disabled={busy} onPress={() => setDialog('confirm')} />
          </View>
        )}
        {a.canDecide && (
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
            <Button testID={`repayment-reject-${r.id}`} label="Reject repayment" variant="secondary" disabled={busy} onPress={() => setDialog('reject')} />
          </View>
        )}
        {a.canCancel && (
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
            <Button testID={`repayment-cancel-${r.id}`} label={cancelFor ? `Cancel for ${cancelFor}` : 'Cancel this payment'} variant="secondary" disabled={busy} onPress={() => setDialog('cancel')} />
          </View>
        )}
      </View>

      <ConfirmDialog
        animated={false}
        visible={dialog === 'confirm'}
        title="Confirm you received this payment?"
        message={`${name(r.fromMemberId)} says they paid ${name(r.toMemberId)} ${money}.${forName ? ` You are confirming for ${forName}.` : ''} Once confirmed it counts in the balances and can't be edited. If it was a mistake, a correction can be requested later.`}
        confirmLabel="Confirm receipt"
        busy={confirm.isPending}
        error={dialogError}
        onConfirm={doConfirm}
        onCancel={close}
      />
      <ConfirmDialog
        animated={false}
        visible={dialog === 'reject'}
        title="Reject this payment?"
        message={`You are saying ${forName ?? name(r.toMemberId)} did not receive ${money} from ${name(r.fromMemberId)}. It will be marked rejected and won't change any balance.`}
        confirmLabel="Reject repayment"
        busy={reject.isPending}
        error={dialogError}
        onConfirm={doReject}
        onCancel={close}
      >
        <TextField testID="repayment-reject-reason" label="Reason (optional)" value={reason} onChangeText={setReason} maxLength={REPAYMENT_NOTE_MAX} autoCapitalize="sentences" />
      </ConfirmDialog>
      <ConfirmDialog
        animated={false}
        visible={dialog === 'cancel'}
        title="Cancel this payment?"
        message={`This takes back the ${money} payment from ${name(r.fromMemberId)} to ${name(r.toMemberId)}${cancelFor ? ` (you are acting for ${cancelFor})` : ''}. It will be marked cancelled and won't change any balance. You can record a new one if you need to.`}
        confirmLabel="Cancel this payment"
        cancelLabel="Keep it"
        busy={cancel.isPending}
        error={dialogError}
        onConfirm={doCancel}
        onCancel={close}
      />
    </View>
  );
}
