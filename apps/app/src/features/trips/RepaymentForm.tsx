import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  NO_MONEY_NOTE,
  OWNER_ATTESTED_LABEL,
  canOwnerAttest,
  RECORD_EXPLANATION,
  REPAYMENT_METHODS,
  REPAYMENT_NOTE_MAX,
  checkRepaymentInput,
  confirmationRoute,
  methodLabel,
  newRepaymentId,
  parseRupees,
  payerOptions,
  plainRupees,
  previewRepaymentCapacity,
  receiverOptions,
  type CapacityPreview,
  type RepaymentMethod,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Avatar } from '../../components/Avatar';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { NumericField } from '../../components/NumericField';
import { SegmentedControl } from '../../components/SegmentedControl';
import { TextField } from '../../components/TextField';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useTripBalances } from './expenseApi';
import { useRecordAttestedRepayment, useRecordRepayment, useRepayments } from './repaymentApi';
import { useTripKind } from './tripKindApi';
import { useNameOf } from './RepaymentParts';
import type { RepaymentError } from './repaymentService';

export interface RepaymentPrefill {
  from?: string | undefined;
  to?: string | undefined;
  /** Paise, from a suggested payment. */
  amountMinor?: number | undefined;
}

/**
 * Record a payment that has ALREADY been made outside TripMate. It always starts pending: it changes no balance until the receiver confirms.
 *
 * The capacity line is a PREVIEW worked out on this device from the balances and the payments already waiting; the database makes the final
 * decision (and tells us the real maximum when it refuses). ONE id is made when the form opens and sent on every try, so a retry after a
 * connection problem can never record the payment twice. A second tap while a try is running does nothing.
 */
export function RepaymentForm({ details, prefill }: { details: TripDetails; prefill: RepaymentPrefill }) {
  const { trip } = details;
  const router = useRouter();
  const { colors } = useTheme();
  const userId = useUserId();
  const name = useNameOf(details);
  const ctx = { details, userId };
  const { collaborated, ready } = useTripKind(details);
  // On an owner-managed trip (one account holder plus guests) the owner records settlements for everyone, in one step, labelled as recorded by the owner.
  const attested = canOwnerAttest(details, userId, collaborated);
  const payers = attested ? details.members.map((m) => ({ memberId: m.id, proxy: m.userId !== userId })) : payerOptions(ctx);
  const recordAttested = useRecordAttestedRepayment(trip.id);
  const balances = useTripBalances(trip.id);
  const repayments = useRepayments(trip.id);
  const recordPending = useRecordRepayment(trip.id);
  const record = attested ? recordAttested : recordPending;
  const repaymentId = useRef(newRepaymentId());
  const submitting = useRef(false);

  const initialPayer = payers.find((p) => p.memberId === prefill.from)?.memberId ?? payers[0]?.memberId ?? '';
  const [payerId, setPayerId] = useState(initialPayer);
  const receiversFor = (from: string) => (attested ? details.members.filter((m) => m.id !== from).map((m) => m.id) : receiverOptions(ctx, from));
  const receivers = receiversFor(payerId);
  const [receiverId, setReceiverId] = useState(prefill.to && receiversFor(initialPayer).includes(prefill.to) ? prefill.to : '');
  const [amount, setAmount] = useState(prefill.amountMinor !== undefined && prefill.amountMinor > 0 ? plainRupees(prefill.amountMinor) : '');
  const [method, setMethod] = useState<RepaymentMethod>('upi');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ amount?: string; receiver?: string; form?: string }>({});

  const preview = useMemo<CapacityPreview | null>(() => {
    if (!balances.data || !repayments.data || !payerId || !receiverId) return null;
    try {
      return previewRepaymentCapacity(
        balances.data.map((b) => ({ memberId: b.memberId, netMinor: b.netMinor })),
        repayments.data.map((r) => ({ id: r.id, fromMemberId: r.fromMemberId, toMemberId: r.toMemberId, amountMinor: r.amountMinor, status: r.status })),
        payerId,
        receiverId,
      );
    } catch {
      return null; // a preview that cannot be worked out is simply not shown; the database still decides
    }
  }, [balances.data, repayments.data, payerId, receiverId]);

  const back = () => router.replace(`/trips/${trip.id}/expenses?tab=repayments`);

  // wait until it is known whether this trip has ever had two people with accounts, so the form never flashes the wrong mode
  if (!ready) {
    return (
      <AppText tone="secondary" testID="repayment-new-loading">
        Loading…
      </AppText>
    );
  }
  if (payers.length === 0) {
    return (
      <Card>
        <Banner kind="info" testID="repayment-new-blocked">
          {trip.status === 'archived' ? 'This trip is archived. Restore it from the trip page to record payments.' : 'Only people on the trip can record payments.'}
        </Banner>
        <Button testID="repayment-new-blocked-back" label="Back to repayments" variant="secondary" onPress={back} />
      </Card>
    );
  }

  const payerIsProxy = payers.find((p) => p.memberId === payerId)?.proxy ?? false;
  const meMember = details.members.find((m) => m.userId !== null && m.userId === userId);
  const route = payerId && receiverId && meMember ? confirmationRoute(details, { from: payerId, to: receiverId, createdBy: meMember.id }) : null;
  const money = (m: number) => formatMoney(m, trip.currency);

  function submit() {
    if (submitting.current) return;
    const next: typeof errors = {};
    if (!receiverId) next.receiver = 'Choose who was paid.';
    let amountMinor = 0;
    try {
      amountMinor = parseRupees(amount);
    } catch (e) {
      next.amount = amount.trim() === '' ? 'Enter the amount that was paid.' : e instanceof Error ? e.message : 'Enter an amount like 1200 or 1,200.50.';
    }
    if (!next.amount) {
      const problem = checkRepaymentInput({ amountMinor, method, note, fromMemberId: payerId, toMemberId: receiverId || 'x' });
      if (problem) next.amount = problem;
    }
    setErrors(next);
    if (next.amount || next.receiver) return;

    submitting.current = true;
    record.mutate(
      { repaymentId: repaymentId.current, fromMemberId: payerId, toMemberId: receiverId, amountMinor, method, note: note.trim() === '' ? null : note.trim() },
      {
        onSuccess: () => {
          submitting.current = false;
          router.replace(attested ? `/trips/${trip.id}/expenses?tab=repayments&status=confirmed&notice=attested` : `/trips/${trip.id}/expenses?tab=repayments&status=pending&notice=recorded`);
        },
        onError: (e: RepaymentError) => {
          submitting.current = false;
          if (e.kind === 'exceeds') {
            setErrors({ amount: e.maxMinor !== null ? `The most that can be recorded right now is ${money(e.maxMinor)}. ${e.message}` : e.message });
          } else setErrors({ form: e.message });
          if (e.kind === 'taken') repaymentId.current = newRepaymentId(); // that id belongs to a different payment: the next try starts fresh
        },
      },
    );
  }

  const choice = (selected: boolean, label: string, sub: string | null, onPress: () => void, testID: string, memberName: string) => (
    <Pressable
      key={testID}
      testID={testID}
      onPress={onPress}
      role="radio"
      aria-checked={selected}
      aria-label={sub ? `${label}, ${sub}` : label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2, minHeight: 56, padding: spacing.sm + 2, borderRadius: radius.md, backgroundColor: selected ? colors.surface : colors.surface2, borderWidth: selected ? 2 : 0, borderColor: colors.primaryText }}
    >
      <Avatar name={memberName} size={36} />
      <View style={{ flex: 1 }}>
        <AppText style={{ fontWeight: '600' }}>{label}</AppText>
        {sub && (
          <AppText variant="small" tone="secondary">
            {sub}
          </AppText>
        )}
      </View>
      {selected && <Icon name="check" color={colors.primaryText} size={22} />}
    </Pressable>
  );

  return (
    <>
      <Card>
        <AppText variant="heading" testID="repayment-new-title">
          {attested ? 'Record a settlement' : 'Record a payment'}
        </AppText>
        <AppText testID="repayment-new-explainer">{RECORD_EXPLANATION}</AppText>
        <AppText variant="small" tone="secondary" testID="repayment-new-nomoney">
          {attested
            ? `${NO_MONEY_NOTE} You're managing this trip. You can record this repayment on behalf of your guests. It counts straight away and is shown as "${OWNER_ATTESTED_LABEL}": it is not confirmed by the other person.`
            : `${NO_MONEY_NOTE} It starts as pending and only counts once the person who was paid confirms it.`}
        </AppText>
      </Card>

      <Card>
        <AppText variant="heading">Who paid</AppText>
        {payers.length === 1 ? (
          <AppText testID="repayment-payer-fixed">{`${name(payers[0]!.memberId)} (you)`}</AppText>
        ) : (
          <View style={{ gap: spacing.sm }} role="radiogroup" aria-label="Who paid">
            {payers.map((p) =>
              choice(
                p.memberId === payerId,
                p.proxy ? name(p.memberId) : `${name(p.memberId)} (you)`,
                p.proxy ? 'No account: you record it for them' : null,
                () => {
                  setPayerId(p.memberId);
                  if (receiverId === p.memberId || (!attested && p.proxy && receiverId === details.members.find((m) => m.userId === userId)?.id)) setReceiverId('');
                },
                `repayment-payer-${p.memberId}`,
                name(p.memberId),
              ),
            )}
          </View>
        )}
        {payerIsProxy && !attested && (
          <AppText variant="small" tone="secondary" testID="repayment-proxy-note">
            {`You are recording this for ${name(payerId)}, who has no account. It will show you as the person who recorded it. You can't record a payment from a guest to yourself, because one admin can't act on both sides.`}
          </AppText>
        )}
        {!attested && route && route.kind === 'none' && (
          <Banner kind="info" testID="repayment-route-note">
            {route.message ?? ''}
          </Banner>
        )}

        <AppText variant="heading">Who was paid</AppText>
        <View style={{ gap: spacing.sm }} role="radiogroup" aria-label="Who was paid">
          {receivers.map((id) => choice(id === receiverId, name(id), null, () => (setReceiverId(id), setErrors((e) => ({ ...e, receiver: undefined }))), `repayment-receiver-${id}`, name(id)))}
        </View>
        {errors.receiver && (
          <AppText variant="small" tone="error" testID="repayment-receiver-error">
            {errors.receiver}
          </AppText>
        )}
      </Card>

      <Card>
        <NumericField kind="money" testID="repayment-amount" label={`Amount (${trip.currency})`} value={amount} onChangeText={(v) => (setAmount(v), setErrors((e) => ({ ...e, amount: undefined, form: undefined })))} error={errors.amount} placeholder="1200" />
        {preview && (
          <View style={{ gap: 2, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border }} testID="repayment-capacity">
            <AppText variant="small" style={{ fontWeight: '700' }} testID="repayment-capacity-max">
              {preview.maxMinor > 0 ? `Up to ${money(preview.maxMinor)} can be recorded` : 'Nothing can be recorded between these two right now'}
            </AppText>
            <AppText variant="small" tone="secondary" testID="repayment-capacity-detail">
              {`${name(payerId)} owes ${money(preview.debtMinor)}${preview.reservedOutMinor > 0 ? `, of which ${money(preview.reservedOutMinor)} is already waiting to be confirmed` : ''}. ${name(receiverId)} is owed ${money(preview.creditMinor)}${preview.reservedInMinor > 0 ? `, of which ${money(preview.reservedInMinor)} is already waiting` : ''}.`}
            </AppText>
            <AppText variant="small" tone="secondary">
              This is a preview. The final check is made when you save.
            </AppText>
          </View>
        )}
        {(balances.isPending || repayments.isPending) && receiverId !== '' && (
          <AppText variant="small" tone="secondary" testID="repayment-capacity-loading">
            Checking what can be recorded…
          </AppText>
        )}
        <View style={{ gap: spacing.xs }}>
          <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
            How was it paid?
          </AppText>
          <SegmentedControl label="How was it paid" testIDPrefix="repayment-method" options={REPAYMENT_METHODS.map((m) => ({ value: m, label: methodLabel(m) }))} value={method} onChange={setMethod} />
          <AppText variant="small" tone="secondary">
            Just a label. TripMate doesn&apos;t check or move anything.
          </AppText>
        </View>
        <TextField testID="repayment-note" label="Note (optional)" value={note} onChangeText={setNote} maxLength={REPAYMENT_NOTE_MAX} autoCapitalize="sentences" helper="Don't include private details such as account numbers." />
        <AppText variant="small" tone="secondary" testID="repayment-note-count">{`${note.length}/${REPAYMENT_NOTE_MAX}`}</AppText>
      </Card>

      {errors.form && (
        <Banner kind="error" testID="repayment-form-error">
          {errors.form}
        </Banner>
      )}
      <View style={{ gap: spacing.sm }}>
        <Button testID="repayment-submit" label={attested ? 'Record settlement' : 'Record repayment'} loading={record.isPending} onPress={submit} />
        <Button testID="repayment-cancel" label="Cancel" variant="secondary" disabled={record.isPending} onPress={back} />
      </View>
    </>
  );
}
