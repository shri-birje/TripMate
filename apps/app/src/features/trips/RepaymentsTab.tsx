import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, View } from 'react-native';
import { countByStatus, filterByStatus, groupPending, repaymentStateLabel, type Repayment, type RepaymentState, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { SlidingSegments } from '../../components/SlidingSegments';
import { duration, useReducedMotion } from '../../theme/motion';
import { spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { PaymentsToConfirmCard, RecordRepaymentCard } from './PaymentsSection';
import { usePaymentsToConfirm } from './repaymentApi';
import { RepaymentCard } from './RepaymentCard';

const EMPTY: Record<RepaymentState, string> = {
  pending: 'No payments are waiting to be confirmed.',
  confirmed: 'No payments have been confirmed yet.',
  rejected: 'No payments have been rejected.',
  cancelled: 'No payments have been cancelled.',
};

const EXPLAIN: Record<RepaymentState, string> = {
  pending: "Waiting for the person who was paid. These don't change anyone's balance yet.",
  confirmed: 'These count in the balances, unless a correction has been applied to them.',
  rejected: "The person who was paid said they didn't receive these. They don't change any balance.",
  cancelled: "Taken back by the person who recorded or paid them. They don't change any balance.",
};

/** A short fade when the list changes (about 160 ms; none when the person has asked for reduced motion). */
function Fade({ id, children }: { id: string; children: ReactNode }) {
  const reduced = useReducedMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) {
      opacity.setValue(1);
      return;
    }
    opacity.setValue(0.25);
    const anim = Animated.timing(opacity, { toValue: 1, duration: duration('tab', reduced) - 60, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    anim.start();
    return () => anim.stop();
  }, [id, reduced, opacity]);
  return <Animated.View style={{ opacity, gap: spacing.sm, alignSelf: 'stretch' }}>{children}</Animated.View>;
}

/**
 * The Repayments tab: record a payment, what needs the signed-in person's answer, and every payment of the trip under four status filters.
 * The filters only choose what to show; they never change a payment. Which filter is open is kept in the page address when a payment is
 * opened (see RepaymentCard), so coming back lands on the same list. Everything comes from the same queries the rest of the app uses, so
 * confirming, rejecting or cancelling a payment refreshes this list and the Balances tab together.
 */
export function RepaymentsTab({ details, initialFilter }: { details: TripDetails; initialFilter: RepaymentState }) {
  const userId = useUserId();
  const { repayments, reversals } = usePaymentsToConfirm(details);
  const [filter, setFilter] = useState<RepaymentState>(initialFilter);
  const list = repayments.data;
  const counts = useMemo(() => (list ? countByStatus(list) : null), [list]);
  const shown = useMemo(() => (list ? filterByStatus(list, filter) : []), [list, filter]);
  const groups = useMemo(() => (list && filter === 'pending' ? groupPending({ details, userId }, list) : null), [list, filter, details, userId]);
  const loading = repayments.isPending || reversals.isPending;
  const failed = repayments.error ?? reversals.error;
  const ready = !!list && !!reversals.data;

  const card = (r: Repayment, needsAction = false) => <RepaymentCard key={r.id} details={details} repayment={r} reversals={reversals.data ?? []} returnFilter={filter} needsAction={needsAction} />;

  return (
    <>
      <RecordRepaymentCard details={details} />
      <PaymentsToConfirmCard details={details} />

      <Card testID="repayment-history-card">
        <View style={{ gap: 2 }}>
          <AppText variant="heading">All payments</AppText>
          <AppText variant="small" tone="secondary">
            Payments people made outside TripMate and recorded here. Choosing a filter only changes what you see.
          </AppText>
        </View>
        <SlidingSegments<RepaymentState>
          label="Payment status"
          testIDPrefix="repayment-filter"
          value={filter}
          onChange={setFilter}
          options={(['pending', 'confirmed', 'rejected', 'cancelled'] as const).map((s) => ({ value: s, label: repaymentStateLabel(s), ...(counts ? { count: counts[s] } : {}) }))}
        />

        {loading && (
          <AppText tone="secondary" testID="repayment-history-card-loading">
            Loading payments…
          </AppText>
        )}
        {failed && !ready && (
          <View style={{ gap: spacing.sm }}>
            <Banner kind="error" testID="repayment-history-card-error">
              {failed.message}
            </Banner>
            <Button
              testID="repayment-history-card-retry"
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

        {ready && (
          <Fade id={filter}>
            <AppText variant="small" tone="secondary" testID="repayment-filter-explain">
              {EXPLAIN[filter]}
            </AppText>
            {list.length > 0 && (
              <AppText variant="small" tone="secondary" testID="repayment-history-count">
                {`${list.length.toLocaleString('en-IN')} ${list.length === 1 ? 'payment' : 'payments'} recorded on this trip`}
              </AppText>
            )}
            {shown.length === 0 && (
              <AppText tone="secondary" testID={list.length === 0 ? 'repayment-history-card-empty' : 'repayment-filter-empty'}>
                {list.length === 0 ? 'No payments have been recorded yet.' : EMPTY[filter]}
              </AppText>
            )}
            {groups ? (
              <View style={{ gap: spacing.md, alignSelf: 'stretch' }} testID="repayment-list">
                <Group title="Needs your response" testID="repayment-group-mine" items={groups.needsMyResponse} render={(r) => card(r, true)} />
                <Group title="Waiting for someone else" testID="repayment-group-waiting" items={groups.waitingForOthers} render={(r) => card(r)} />
                <Group title="Other payments in the group" testID="repayment-group-others" items={groups.others} render={(r) => card(r)} />
              </View>
            ) : (
              shown.length > 0 && (
                <View style={{ gap: spacing.sm, alignSelf: 'stretch' }} testID="repayment-list">
                  {shown.map((r) => card(r))}
                </View>
              )
            )}
          </Fade>
        )}
      </Card>
    </>
  );
}

function Group({ title, testID, items, render }: { title: string; testID: string; items: Repayment[]; render: (r: Repayment) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <View style={{ gap: spacing.sm, alignSelf: 'stretch' }} testID={testID}>
      <AppText variant="small" style={{ fontWeight: '700' }}>{`${title} (${items.length})`}</AppText>
      {items.map(render)}
    </View>
  );
}
