import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { canAddExpense, expenseTotals, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import { useExpenses } from './expenseApi';
import { CountBadge } from './PaymentsSection';
import { usePaymentsToConfirm } from './repaymentApi';
import { RowsSkeleton } from '../../components/skeletons';

interface Props {
  details: TripDetails;
  userId: string | null;
}

/**
 * A short summary of the trip's expenses with the two ways in: see them all, or add one. The detail lives on its own screens so this
 * page stays calm. Who may add is decided by the database (active members of an active trip); this only decides what to show.
 */
export function ExpensesCard({ details, userId }: Props) {
  const { trip } = details;
  const router = useRouter();
  const expenses = useExpenses(trip.id);
  const toConfirm = usePaymentsToConfirm(details);
  const { colors } = useTheme();
  const add = canAddExpense(details, userId);
  const totals = expenses.data ? expenseTotals(expenses.data) : null;

  return (
    <Card>
      <AppText variant="heading">Expenses</AppText>

      {expenses.isPending && (
        <RowsSkeleton testID="expenses-card-loading" rows={3} label="Loading expenses" />
      )}

      {expenses.error && !expenses.data && (
        <View style={{ gap: spacing.sm }}>
          <Banner kind="error" testID="expenses-card-error">
            {expenses.error.message}
          </Banner>
          {expenses.error.kind !== 'unavailable' && <Button testID="expenses-card-retry" label="Try again" variant="secondary" onPress={() => void expenses.refetch()} loading={expenses.isFetching} />}
        </View>
      )}

      {totals && (
        <View style={{ gap: 2 }}>
          {totals.count === 0 ? (
            <AppText tone="secondary" testID="expenses-summary">
              No expenses yet.
            </AppText>
          ) : (
            <>
              <AppText testID="expenses-summary">{`${totals.count} ${totals.count === 1 ? 'expense' : 'expenses'} · ${formatMoney(totals.totalMinor, trip.currency)} in total`}</AppText>
              {totals.deletedCount > 0 && (
                <AppText variant="small" tone="secondary" testID="expenses-deleted-summary">
                  {`${totals.deletedCount} deleted`}
                </AppText>
              )}
            </>
          )}
        </View>
      )}

      {toConfirm.count > 0 && (
        <Pressable
          testID="trip-payments-to-confirm"
          onPress={() => router.push(`/trips/${trip.id}/expenses?tab=repayments`)}
          role="link"
          aria-label={`${toConfirm.count} ${toConfirm.count === 1 ? 'payment' : 'payments'} to confirm. Open repayments`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48, padding: spacing.sm + 2, borderRadius: 12, backgroundColor: colors.surface2 }}
        >
          <CountBadge count={toConfirm.count} testID="trip-payments-to-confirm-badge" />
          <AppText style={{ flex: 1, fontWeight: '600' }}>{toConfirm.count === 1 ? 'A payment is waiting for you' : `${toConfirm.count} payments are waiting for you`}</AppText>
          <AppText variant="small" tone="brand" style={{ fontWeight: '600' }}>
            Review
          </AppText>
        </Pressable>
      )}

      {totals && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {add.canAdd ? (
            <View style={{ flexGrow: 1, flexBasis: 140 }}>
              <Button testID="expense-add" label="Add expense" onPress={() => router.push(`/trips/${trip.id}/expenses/new`)} />
            </View>
          ) : (
            <AppText variant="small" tone="secondary" testID="expense-add-note">
              {add.reason === 'archived' ? 'This trip is archived. Restore it to add expenses.' : 'Only people on the trip can add expenses.'}
            </AppText>
          )}
          <View style={{ flexGrow: 1, flexBasis: 140 }}>
            <Button testID="expenses-open" label={totals.count === 0 && !add.canAdd ? 'Open expenses' : 'View expenses'} variant="secondary" onPress={() => router.push(`/trips/${trip.id}/expenses`)} />
          </View>
        </View>
      )}
    </Card>
  );
}
