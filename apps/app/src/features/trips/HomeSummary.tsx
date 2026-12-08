import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, View } from 'react-native';
import { budgetProgress, myLines, mySpending, sharedLines, type Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { SurfaceContext } from '../../components/Surface';
import { Icon } from '../../components/Icon';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useMyBudget } from './budgetApi';
import { useActionCountsAcrossTrips } from './dashboardApi';
import { useExpenses } from './expenseApi';
import { WRAPS } from './RepaymentParts';
import { useTripDetails } from './tripDetailsApi';

/** The trip's own line: what it has cost YOU (private expenses plus your share), and your budget if you set one. */
function FocusLine({ trip }: { trip: Trip }) {
  const router = useRouter();
  const { colors } = useTheme();
  const soft = { color: colors.onPrimary, opacity: 0.8 } as const;
  const strong = { color: colors.onPrimary } as const;
  const userId = useUserId();
  const details = useTripDetails(trip.id);
  const expenses = useExpenses(trip.id);
  const myBudget = useMyBudget(trip.id);
  const me = details.data?.members.find((m) => m.userId !== null && m.userId === userId) ?? null;
  const money = (m: number) => formatMoney(m, trip.currency);
  const computed = useMemo(() => {
    if (!expenses.data || !me) return null;
    const spending = mySpending(expenses.data, me.id);
    const tripCost = sharedLines(expenses.data).reduce((a, l) => a + l.costMinor, 0);
    const mine = myLines(expenses.data, me.id).reduce((a, l) => a + l.costMinor, 0);
    return { spending, tripCost, mine };
  }, [expenses.data, me]);
  const progress = computed
    ? myBudget.data
      ? { label: 'your budget', p: budgetProgress(myBudget.data, computed.spending.totalMinor) }
      : trip.budgetMinor
        ? { label: 'the trip budget', p: budgetProgress(trip.budgetMinor, computed.tripCost) }
        : null
    : null;
  return (
    <Pressable
      testID="home-focus"
      onPress={() => router.push(`/trips/${trip.id}/expenses?tab=budget`)}
      role="link"
      aria-label={`${trip.name}. Open budget`}
      style={{ gap: 2, minHeight: 48 }}
    >
      <AppText variant="small" style={[WRAPS, soft]}>
        {trip.name}
      </AppText>
      {computed ? (
        <>
          <AppText variant="heading" style={strong} testID="home-focus-spent">{`You've spent ${money(computed.spending.totalMinor)}`}</AppText>
          {progress && (
            <AppText variant="small" testID="home-focus-budget" style={[WRAPS, progress.p.status === 'ok' ? soft : { ...strong, fontWeight: '600' }]}>
              {progress.p.status === 'over'
                ? `Over ${progress.label} by ${money(-(progress.p.remainingMinor ?? 0))}`
                : `${money(progress.p.remainingMinor ?? 0)} left of ${progress.label} (${progress.p.percent}% used)`}
            </AppText>
          )}
        </>
      ) : expenses.isError || details.isError ? (
        <AppText variant="small" style={soft} testID="home-focus-unavailable">
          Spending could not be loaded.
        </AppText>
      ) : (
        <AppText variant="small" style={soft}>
          Loading…
        </AppText>
      )}
    </Pressable>
  );
}

/**
 * The Home summary: ONE compact card with the current trip's spending and budget, and what is waiting for the person across all their trips.
 * The waiting count is the sum of per-trip counts; if any trip could not be read it says so and offers Try again, never a smaller number as if
 * it were the total.
 */
export function HomeSummary({ focus, tripIds }: { focus: Trip | null; tripIds: string[] }) {
  const router = useRouter();
  const { colors } = useTheme();
  const { combined, loading, refetch, retrying } = useActionCountsAcrossTrips(tripIds);
  const soft = { color: colors.onPrimary, opacity: 0.8 } as const;
  const firstWithItems = null as string | null;
  void firstWithItems;
  return (
    <View testID="home-summary" style={{ backgroundColor: colors.primary, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm + 2 }}>
      <SurfaceContext.Provider value="page">
      {focus && <FocusLine trip={focus} />}
      {focus && <View style={{ height: 1, backgroundColor: colors.onPrimary, opacity: 0.22 }} />}
      {loading && !combined.complete ? (
        <AppText variant="small" style={soft} testID="home-waiting-loading">
          Checking what is waiting for you…
        </AppText>
      ) : combined.complete ? (
        combined.total === 0 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Icon name="check" color={colors.onPrimary} size={20} />
            <AppText testID="home-waiting-none" style={{ fontWeight: '600', flex: 1, minWidth: 0, color: colors.onPrimary }}>
              You&apos;re all caught up.
            </AppText>
          </View>
        ) : (
          <Pressable testID="home-waiting" onPress={() => router.push(`/trips/${tripIds[0]}/expenses?tab=repayments`)} role="link" aria-label={`${combined.total} items need your response`} style={{ minHeight: 44, justifyContent: 'center' }}>
            <AppText testID="home-waiting-count" style={{ fontWeight: '600', color: colors.onPrimary }}>{`${combined.total} ${combined.total === 1 ? 'item needs' : 'items need'} your response`}</AppText>
            <AppText variant="small" style={soft}>
              Open a trip and choose Repayments to answer.
            </AppText>
          </Pressable>
        )
      ) : (
        <View style={{ gap: spacing.sm }} testID="home-waiting-incomplete">
          <AppText style={{ fontWeight: '600', color: colors.onPrimary }}>{`We couldn't check ${combined.failed} of ${combined.failed + combined.loaded} ${combined.failed + combined.loaded === 1 ? 'trip' : 'trips'}, so the number of items waiting for you isn't known.`}</AppText>
          <Button testID="home-waiting-retry" label="Try again" variant="secondary" onPress={refetch} loading={retrying} />
        </View>
      )}
      </SurfaceContext.Provider>
    </View>
  );
}
