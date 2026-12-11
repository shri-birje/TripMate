import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, View, useWindowDimensions } from 'react-native';
import {
  canAddExpense,
  expenseTotals,
  groupExpensesIntoSections,
  tripExperience,
  parseRepaymentFilter,
  payerOptions,
  personLabels,
  type RepaymentState,
  type ExpenseCategory,
  type StoredExpense,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../../../../components/AppText';
import { Banner } from '../../../../../components/Banner';
import { Button } from '../../../../../components/Button';
import { Card } from '../../../../../components/Card';
import { SlidingSegments } from '../../../../../components/SlidingSegments';
import { UnderlineTabs } from '../../../../../components/UnderlineTabs';
import { BudgetTab } from '../../../../../features/trips/BudgetTab';
import { useTripKind } from '../../../../../features/trips/tripKindApi';
import { useUserId } from '../../../../../features/auth/AuthProvider';
import { useExpenseCategories, useExpenses, useTripBalances } from '../../../../../features/trips/expenseApi';
import { MemberBalances } from '../../../../../features/trips/BalancesView';
import { ExpenseDayCard, ExpenseRow } from '../../../../../features/trips/ExpenseDayCard';
import { InsightsTab } from '../../../../../features/trips/InsightsTab';
import { CountBadge } from '../../../../../features/trips/PaymentsSection';
import { RepaymentsTab } from '../../../../../features/trips/RepaymentsTab';
import { usePaymentsToConfirm } from '../../../../../features/trips/repaymentApi';
import { SettlementPlanCard } from '../../../../../features/trips/SettlementPlanCard';
import { TripScope } from '../../../../../features/trips/TripScope';
import { formatMoney } from '../../../../../lib/format';
import { spacing } from '../../../../../theme/tokens';
import { RowsSkeleton } from '../../../../../components/skeletons';

type Tab = 'list' | 'balances' | 'repayments' | 'insights' | 'budget';

const NOTICES: Record<string, string> = {
  added: 'Expense added.',
  saved: 'Expense saved.',
  deleted: 'Expense deleted. You can restore it from the Deleted section.',
  restored: 'Expense restored.',
  recorded: 'Repayment recorded. It is pending until the person who was paid confirms it.',
  attested: 'Recorded by trip owner. It counts now; it was not confirmed by the other person.',
};

/**
 * The trip's expenses and who owes whom, on one screen with two tabs.
 *
 * Everything shown comes from the database: the expenses, the shares it stored, and the balances it computes. Who may open this is
 * decided by the database (only active members of the trip can read anything).
 */
export default function ExpensesScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[]; notice?: string | string[]; tab?: string | string[]; status?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  const notice = (Array.isArray(params.notice) ? params.notice[0] : params.notice) ?? '';
  const tab = (Array.isArray(params.tab) ? params.tab[0] : params.tab) ?? '';
  const initialTab: Tab = tab === 'balances' ? 'balances' : tab === 'repayments' ? 'repayments' : tab === 'insights' ? 'insights' : tab === 'budget' ? 'budget' : 'list';
  const initialFilter = parseRepaymentFilter(Array.isArray(params.status) ? params.status[0] : params.status);
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}`} backLabel="← Back to trip" title="Expenses">
      {(details, reload) => <ExpensesBody key={details.trip.id} details={details} reload={reload} notice={NOTICES[notice] ?? null} initialTab={initialTab} initialFilter={initialFilter} />}
    </TripScope>
  );
}

function ExpensesBody({ details, reload, notice, initialTab, initialFilter }: { details: TripDetails; reload: () => void; notice: string | null; initialTab: Tab; initialFilter: RepaymentState }) {
  const { trip } = details;
  const router = useRouter();
  const { width } = useWindowDimensions();
  const userId = useUserId();
  const [tab, setTab] = useState<Tab>(initialTab);
  const add = canAddExpense(details, userId);
  const expenses = useExpenses(trip.id);
  const categories = useExpenseCategories();
  const toConfirm = usePaymentsToConfirm(details); // the count beside "Repayments": only items the person can answer
  const { kind } = useTripKind(details);
  const exp = tripExperience(kind);
  // A genuine solo trip has nobody to settle with, so Balances and Repayments are hidden; if a payment was ever recorded they stay reachable.
  const hasHistory = (toConfirm.repayments.data?.length ?? 0) > 0;
  const showMoney = exp.balances || hasHistory;
  const [view, setView] = useState<'shared' | 'private'>('shared');
  // a tab that is not offered on this kind of trip falls back to Expenses
  const activeTab: Tab = (tab === 'balances' || tab === 'repayments') && !showMoney ? 'list' : tab;

  return (
    <>
      {notice && (
        <Banner kind="success" testID="expenses-notice">
          {notice}
        </Banner>
      )}
      <UnderlineTabs<Tab>
        label="Show"
        testIDPrefix="expenses-tab"
        options={[
          { value: 'list', label: 'Expenses' },
          ...(showMoney ? [{ value: 'balances' as const, label: 'Balances' }] : []),
          ...(showMoney
            ? [
                {
                  value: 'repayments' as const,
                  label: kind === 'owner_managed' ? 'Settle up' : 'Repayments',
                  badge: toConfirm.count,
                  ...(toConfirm.count > 0 ? { accessibilityLabel: `Repayments, ${toConfirm.count} ${toConfirm.count === 1 ? 'item needs' : 'items need'} your response` } : {}),
                },
              ]
            : []),
          { value: 'insights', label: 'Insights' },
          { value: 'budget', label: 'Budget' },
        ]}
        value={activeTab}
        onChange={setTab}
      />

      {activeTab === 'list' ? (
        <>
          {kind !== 'solo' && (
            <SlidingSegments<'shared' | 'private'>
              label="Which expenses"
              testIDPrefix="expenses-view"
              value={view}
              onChange={setView}
              options={[
                { value: 'shared', label: 'Shared' },
                { value: 'private', label: 'Only me' },
              ]}
            />
          )}
          {add.canAdd ? (
            <View style={width >= 1024 ? { alignSelf: 'flex-start', minWidth: 220 } : undefined}>
              <Button testID="expense-add" label={view === 'private' && kind !== 'solo' ? 'Add private expense' : 'Add expense'} onPress={() => router.push(`/trips/${trip.id}/expenses/new${view === 'private' && kind !== 'solo' ? '?for=me' : ''}`)} />
            </View>
          ) : (
            <AppText variant="small" tone="secondary" testID="expense-add-note">
              {add.reason === 'archived' ? 'This trip is archived. Restore it to add expenses.' : 'Only people on the trip can add expenses.'}
            </AppText>
          )}
          {expenses.isPending && (
            <RowsSkeleton testID="expenses-loading" rows={5} label="Loading expenses" />
          )}
          {expenses.error && !expenses.data && (
            <Card>
              <Banner kind="error" testID="expenses-error">
                {expenses.error.message}
              </Banner>
              {expenses.error.kind !== 'unavailable' && <Button testID="expenses-retry" label="Try again" variant="secondary" onPress={() => void expenses.refetch()} loading={expenses.isFetching} />}
            </Card>
          )}
          {expenses.data && <ExpenseList key={`${trip.id}-${view}`} details={details} expenses={expenses.data.filter((e) => (view === 'private' && kind !== 'solo' ? e.scope === 'personal' : e.scope !== 'personal'))} categories={categories.data ?? []} privateView={view === 'private' && kind !== 'solo'} />}
        </>
      ) : activeTab === 'balances' ? (
        <BalancesTab details={details} reload={reload} onOpenRepayments={() => setTab('repayments')} actionCount={toConfirm.count} />
      ) : activeTab === 'repayments' ? (
        <RepaymentsTab details={details} initialFilter={initialFilter} />
      ) : activeTab === 'budget' ? (
        <BudgetTab details={details} />
      ) : (
        <InsightsTab details={details} />
      )}
    </>
  );
}

function ExpenseList({ details, expenses, categories, privateView = false }: { details: TripDetails; expenses: StoredExpense[]; categories: readonly ExpenseCategory[]; privateView?: boolean }) {
  const [showDeleted, setShowDeleted] = useState(false);
  // Which trip days are open. All start closed; several can be open together. Held here so a refresh of the data keeps them as they are.
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<string>>(() => new Set());
  const toggleDay = (iso: string) =>
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(iso)) next.delete(iso);
      else next.add(iso);
      return next;
    });
  const labels = personLabels(details);
  const live = expenses.filter((e) => !e.deleted);
  const deleted = expenses.filter((e) => e.deleted);
  // The shared list's summary never counts private expenses; in the private view the summary is of the private expenses listed (they are the person's own).
  const totals = privateView
    ? { count: live.length, totalMinor: live.reduce((sum, e) => sum + e.amountMinor, 0), deletedCount: deleted.length }
    : expenseTotals(expenses);
  // Before the trip, the numbered trip days, and After the trip; the first and last appear only when they have expenses (ADR-072)
  const sections = groupExpensesIntoSections(live, details.trip.startDate, details.trip.endDate);
  const days = [...sections.before, ...sections.days, ...sections.after];

  if (expenses.length === 0) {
    return (
      <Card>
        <AppText variant="heading" testID="expenses-empty-title">
          {privateView ? 'No private expenses yet' : 'No expenses yet'}
        </AppText>
        <AppText tone="secondary" testID="expenses-empty">
          {privateView ? 'Private expenses are only visible to you and never change what anyone owes.' : "Add the first expense and the trip's spending will start to fill in."}
        </AppText>
      </Card>
    );
  }
  return (
    <>
      {live.length === 0 && (
        <AppText tone="secondary" testID="expenses-none-live">
          Every expense has been deleted. You can restore them below.
        </AppText>
      )}
      {/* One group per trip day that has expenses: Day 1 is the trip's start day, worked out from each expense's own date. */}
      <View style={{ gap: spacing.sm }}>
      <AppText variant="small" tone="secondary" testID="expenses-count" style={{ fontWeight: '600' }}>
        {`${totals.count} ${totals.count === 1 ? 'expense' : 'expenses'} · ${formatMoney(totals.totalMinor, details.trip.currency)} in total`}
      </AppText>
      <View style={{ width: '100%', minWidth: 0, gap: spacing.md }} testID="expenses-list">
        {days.map((g) => (
          <ExpenseDayCard
            key={g.dateIso}
            group={g}
            details={details}
            categories={categories}
            labels={labels}
            open={expandedDays.has(g.dateIso)}
            onToggle={() => toggleDay(g.dateIso)}
          />
        ))}
      </View>
      </View>
      {deleted.length > 0 && (
        <View style={{ gap: spacing.sm }}>
          <Pressable
            testID="expenses-deleted-toggle"
            onPress={() => setShowDeleted((v) => !v)}
            role="button"
            aria-expanded={showDeleted}
            aria-label={`Deleted expenses, ${deleted.length}. ${showDeleted ? 'Hide' : 'Show'}`}
            style={{ minHeight: 44, justifyContent: 'center' }}
          >
            <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
              {`${showDeleted ? '▾' : '▸'} Deleted (${deleted.length})`}
            </AppText>
          </Pressable>
          {showDeleted && (
            <Card>
              <View style={{ gap: spacing.xs }} testID="expenses-deleted-list">
                {deleted.map((e) => (
                  <ExpenseRow key={e.id} details={details} expense={e} categories={categories} labels={labels} />
                ))}
              </View>
            </Card>
          )}
        </View>
      )}
    </>
  );
}

/**
 * Balances: what the trip's money looks like. The official balances (expenses plus CONFIRMED repayments, from the database) and the
 * suggested payments. Managing repayments (recording, confirming, history, corrections) lives in the Repayments tab; this tab only keeps a
 * compact shortcut to it. Pending repayments are shown apart as information and never change a balance.
 */
function BalancesTab({ details, reload, onOpenRepayments, actionCount }: { details: TripDetails; reload: () => void; onOpenRepayments: () => void; actionCount: number }) {
  const router = useRouter();
  const userId = useUserId();
  const canRecord = payerOptions({ details, userId }).length > 0;
  return (
    <>
      <BalancesBody details={details} reload={reload} />
      <Card testID="balances-repayments-shortcut">
        <View style={{ gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <AppText variant="heading" style={{ flex: 1, minWidth: 0 }}>
              Repayments
            </AppText>
            <CountBadge count={actionCount} testID="balances-shortcut-badge" />
          </View>
          <AppText variant="small" tone="secondary">
            {actionCount > 0 ? `${actionCount} ${actionCount === 1 ? 'item needs' : 'items need'} your response.` : 'Record payments made outside TripMate and see their history.'}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {canRecord && (
            <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
              <Button testID="balances-record" label="Record repayment" onPress={() => router.push(`/trips/${details.trip.id}/repayments/new`)} />
            </View>
          )}
          <View style={{ flexGrow: 1, flexBasis: 150, maxWidth: '100%', minWidth: 0 }}>
            <Button testID="balances-view-repayments" label="View repayments" variant="secondary" onPress={onOpenRepayments} />
          </View>
        </View>
      </Card>
    </>
  );
}

/** One line, only when it applies: how many counted payments were recorded by the trip owner and not confirmed by the other person. */
function OwnerRecordedLine({ details }: { details: TripDetails }) {
  const { repayments, reversals } = usePaymentsToConfirm(details);
  const count = (repayments.data ?? []).filter((r) => r.status === 'confirmed' && r.confirmationBasis === 'owner_attested' && !(reversals.data ?? []).some((v) => v.repaymentId === r.id && v.status === 'applied')).length;
  if (count === 0) return null;
  return (
    <AppText variant="small" tone="secondary" testID="balances-owner-recorded">
      {`${count} ${count === 1 ? 'payment was' : 'payments were'} recorded by the trip owner and ${count === 1 ? 'is' : 'are'} not confirmed by the other person.`}
    </AppText>
  );
}

function BalancesBody({ details, reload }: { details: TripDetails; reload: () => void }) {
  const { trip } = details;
  const balances = useTripBalances(trip.id);
  void reload;

  if (balances.isPending) {
    return (
      <RowsSkeleton testID="balances-loading" rows={4} label="Loading balances" />
    );
  }
  if (balances.error && !balances.data) {
    return (
      <Card>
        <Banner kind="error" testID="balances-error">
          {balances.error.message}
        </Banner>
        {balances.error.kind !== 'unavailable' && <Button testID="balances-retry" label="Try again" variant="secondary" onPress={() => void balances.refetch()} loading={balances.isFetching} />}
      </Card>
    );
  }
  const lines = balances.data ?? [];
  return (
    <>
      <MemberBalances details={details} lines={lines} />
      <OwnerRecordedLine details={details} />
      <SettlementPlanCard details={details} lines={lines} />
      <AppText variant="small" tone="secondary" testID="balances-later">
        These figures count the trip&apos;s expenses and confirmed payments only. Payments still waiting for confirmation, rejected and cancelled ones, and suggestions never change them.
      </AppText>
    </>
  );
}
