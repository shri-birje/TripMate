import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { WHY_CONFIRM_NOTE, payerOptions, whenLabel, type ActionItem, type Repayment, type TripDetails, type WaitingItem } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { usePaymentsToConfirm } from './repaymentApi';
import { RepaymentActionBar } from './RepaymentActionBar';
import { PaymentDirection, WRAPS, useNameOf } from './RepaymentParts';
import { RowsSkeleton } from '../../components/skeletons';

/** A small round count (the badge). Spoken as part of the label it sits in, so it is hidden from screen readers itself. */
export function CountBadge({ count, testID }: { count: number; testID?: string }) {
  const { colors } = useTheme();
  if (count <= 0) return null;
  return (
    <View aria-hidden testID={testID} style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
      <AppText variant="small" style={{ color: colors.onPrimary, fontWeight: '700', fontSize: 12, lineHeight: 16 }}>
        {count > 99 ? '99+' : String(count)}
      </AppText>
    </View>
  );
}

/** "Record repayment": the entry point. It says plainly that nothing is moved or paid by the app. */
export function RecordRepaymentCard({ details }: { details: TripDetails }) {
  const router = useRouter();
  const userId = useUserId();
  const can = payerOptions({ details, userId }).length > 0;
  return (
    <Card testID="record-repayment-card">
      {can ? (
        <Button testID="repayment-record" label="Record repayment" onPress={() => router.push(`/trips/${details.trip.id}/repayments/new`)} />
      ) : null}
      <AppText variant="small" tone="secondary" testID={can ? 'record-repayment-text' : 'repayment-record-note'}>
        {can ? 'Record money you have already paid outside TripMate.' : details.trip.status === 'archived' ? "This trip is archived, so new payments can't be recorded. Payments already waiting can still be answered." : 'Only people on the trip can record payments.'}
      </AppText>
    </Card>
  );
}

const KIND_LABEL: Record<ActionItem['kind'], string> = {
  confirm_receipt: 'Confirm or reject this payment',
  answer_correction: 'A correction is waiting for your answer',
  decide_override: 'An admin override needs your decision',
};

/**
 * "Payments to confirm": only what the signed-in person can decide now. The count in the badge is the number of these items. Payments the
 * person started themselves are listed apart as "waiting for others" and are not counted.
 */
export function PaymentsToConfirmCard({ details }: { details: TripDetails }) {
  const router = useRouter();
  const { colors } = useTheme();
  const [why, setWhy] = useState(false);
  const name = useNameOf(details);
  const { items, count, isPending, error, repayments, reversals } = usePaymentsToConfirm(details);
  const byId = new Map((repayments.data ?? []).map((r) => [r.id, r]));
  const money = (m: number) => formatMoney(m, details.trip.currency);

  return (
    <Card tone="strong" accent testID="payments-to-confirm">
      {(count > 0 || !items || items.waitingForOthers.length > 0) && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <AppText variant="heading" style={{ flex: 1, minWidth: 0 }}>
            {count > 0 || !items ? 'Needs your response' : 'Waiting on others'}
          </AppText>
          <CountBadge count={count} testID="payments-to-confirm-badge" />
        </View>
      )}
      {items && items.toAnswer.length > 0 && (
        <View style={{ gap: spacing.xs }}>
          <Pressable testID="payments-why-toggle" onPress={() => setWhy((v) => !v)} role="button" aria-expanded={why} style={{ minHeight: 32, justifyContent: 'center' }}>
            <AppText variant="small" tone="brand" style={{ fontWeight: '600' }}>
              {why ? 'Hide: why does this need confirming?' : 'Why does this need confirming?'}
            </AppText>
          </Pressable>
          {why && (
            <AppText variant="small" tone="secondary" testID="payments-why-confirm">
              {WHY_CONFIRM_NOTE}
            </AppText>
          )}
        </View>
      )}

      {isPending && (
        <RowsSkeleton testID="payments-loading" rows={3} label="Loading payments" />
      )}
      {error && !items && (
        <View style={{ gap: spacing.sm }}>
          <Banner kind="error" testID="payments-error">
            {error.message}
          </Banner>
          <Button
            testID="payments-retry"
            label="Try again"
            variant="secondary"
            onPress={() => {
              void repayments.refetch();
              void reversals.refetch();
            }}
            loading={repayments.isFetching || reversals.isFetching}
          />
        </View>
      )}

      {items && items.toAnswer.length === 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Icon name="check" color={colors.statusOkOnSurface} size={20} />
          <AppText testID="payments-none" style={{ flex: 1, minWidth: 0, fontWeight: '600' }}>
            You&apos;re all caught up.
          </AppText>
        </View>
      )}
      {items && items.toAnswer.length > 0 && (
        <View style={{ gap: spacing.sm }} testID="payments-to-answer">
          {items.toAnswer.map((it) => {
            const r = byId.get(it.repaymentId);
            if (!r) return null;
            return (
              <View key={`${it.kind}-${it.reversalId ?? it.repaymentId}`} testID={`payment-item-${it.repaymentId}`} style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface }}>
                <AppText variant="small" tone="brand" style={{ fontWeight: '700' }} testID={`payment-item-kind-${it.repaymentId}`}>
                  {KIND_LABEL[it.kind]}
                </AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.md, rowGap: spacing.xs }}>
                  <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                    <PaymentDirection from={name(r.fromMemberId)} to={name(r.toMemberId)} />
                    <AppText variant="small" tone="secondary" style={WRAPS}>{`Waiting since ${whenLabel(it.since)}`}</AppText>
                  </View>
                  <AppText variant="heading" style={[{ fontSize: 18, lineHeight: 24 }, WRAPS]}>
                    {money(r.amountMinor)}
                  </AppText>
                </View>
                {it.forMemberId && (
                  <AppText variant="small" tone="secondary">{`You would be answering for ${name(it.forMemberId)}, who has no account.`}</AppText>
                )}
                {it.kind === 'confirm_receipt' ? (
                  <RepaymentActionBar details={details} repayment={r} compact />
                ) : (
                  <Button testID={`payment-item-review-${it.repaymentId}`} label="Review" variant="secondary" onPress={() => router.push(`/trips/${details.trip.id}/repayments/${it.repaymentId}`)} />
                )}
              </View>
            );
          })}
        </View>
      )}

      {items && items.waitingForOthers.length > 0 && (
        <View style={{ gap: spacing.xs }} testID="payments-waiting">
          <AppText variant="small" style={{ fontWeight: '700' }}>
            Waiting for others
          </AppText>
          {items.waitingForOthers.map((w) => waitingRow(w, byId.get(w.repaymentId), name, money, () => router.push(`/trips/${details.trip.id}/repayments/${w.repaymentId}`)))}
        </View>
      )}
    </Card>
  );
}

function waitingRow(w: WaitingItem, r: Repayment | undefined, name: (id: string) => string, money: (m: number) => string, open: () => void) {
  if (!r) return null;
  const text = w.kind === 'my_payment_pending' ? `You recorded ${money(w.amountMinor)} to ${name(r.toMemberId)}. Waiting for ${name(r.toMemberId)} to confirm.` : `You asked for a correction of the ${money(w.amountMinor)} payment between ${name(r.fromMemberId)} and ${name(r.toMemberId)}. Waiting for the other person to answer.`;
  return (
    <View key={`${w.kind}-${w.reversalId ?? w.repaymentId}`} testID={`payment-waiting-${w.repaymentId}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm }}>
      <AppText variant="small" tone="secondary" style={[{ flexGrow: 1, flexBasis: 180 }, WRAPS]}>
        {text}
      </AppText>
      <Button testID={`payment-waiting-open-${w.repaymentId}`} label="Open" variant="ghost" onPress={open} />
    </View>
  );
}
