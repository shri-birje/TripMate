import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  budgetProgress,
  categoryBudgetRows,
  myLines,
  mySpending,
  parseRupees,
  plainRupees,
  sharedLines,
  timeSummary,
  type BudgetProgress,
  type ExpenseCategory,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { NumericField } from '../../components/NumericField';
import { CategoryPicker } from './CategoryPicker';
import { formatMoney } from '../../lib/format';
import { todayIso } from '../../lib/today';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { budgetActionMode } from './budgetEditorMode';
import { useCategoryBudgets, useMyBudget, useSetCategoryBudget, useSetMyBudget } from './budgetApi';
import { useExpenseCategories, useExpenses } from './expenseApi';
import { WRAPS } from './RepaymentParts';
import { useTripKind } from './tripKindApi';
import { CardSkeleton } from '../../components/skeletons';

/** A thin bar showing how much of a budget is used. The state is also written in words, so it is never carried by colour alone. */
function Bar({ p, testID }: { p: BudgetProgress; testID: string }) {
  const { colors } = useTheme();
  const width = Math.min(100, p.percent);
  const color = p.status === 'over' ? colors.statusErrorOnSurface : p.status === 'warning' ? colors.statusWarnOnSurface : colors.primaryText;
  return (
    <View testID={testID} accessible aria-label={`${p.percent} percent used`} style={{ height: 10, borderRadius: 5, backgroundColor: colors.surface2, overflow: 'hidden' }}>
      <View style={{ width: `${width}%`, height: 10, borderRadius: 5, backgroundColor: color }} />
    </View>
  );
}

function statusText(p: BudgetProgress, money: (m: number) => string): { text: string; tone: 'ok' | 'warn' | 'error' | 'secondary' } {
  if (p.status === 'none') return { text: 'No budget set', tone: 'secondary' };
  if (p.status === 'over') return { text: `Over by ${money(-(p.remainingMinor ?? 0))}`, tone: 'error' };
  if (p.status === 'warning') return { text: `${money(p.remainingMinor ?? 0)} left (${p.percent}% used)`, tone: 'warn' };
  return { text: `${money(p.remainingMinor ?? 0)} left (${p.percent}% used)`, tone: 'ok' };
}

/** A budget line: what was spent, the budget, how much is left, and a bar. */
function BudgetLine({ id, label, p, money, note }: { id: string; label: string; p: BudgetProgress; money: (m: number) => string; note?: string }) {
  const s = statusText(p, money);
  const { colors } = useTheme();
  return (
    <View style={{ gap: 6 }} testID={`budget-line-${id}`}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: spacing.md }}>
        <AppText style={[{ fontWeight: '700', flexShrink: 1 }, WRAPS]}>{label}</AppText>
        <AppText style={[{ fontWeight: '700', fontVariant: ['tabular-nums'] }, WRAPS]} testID={`budget-spent-${id}`}>
          {p.budgetMinor === null ? `Spent ${money(p.spentMinor)}` : `${money(p.spentMinor)} of ${money(p.budgetMinor)}`}
        </AppText>
      </View>
      {p.status !== 'none' && <Bar p={p} testID={`budget-bar-${id}`} />}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        {p.status !== 'none' && (
          <View aria-hidden style={{ marginTop: 2 }}>
            <Icon name={p.status === 'over' ? 'close' : p.status === 'warning' ? 'clock' : 'check'} color={p.status === 'over' ? colors.statusErrorOnSurface : p.status === 'warning' ? colors.statusWarnOnSurface : colors.statusOkOnSurface} size={16} />
          </View>
        )}
        <AppText variant="small" tone={s.tone} testID={`budget-status-${id}`} style={[{ flex: 1 }, WRAPS]}>
          {s.text}
        </AppText>
      </View>
      {note && (
        <AppText variant="small" tone="secondary" style={WRAPS}>
          {note}
        </AppText>
      )}
    </View>
  );
}

/** A small editor for one amount: type it, save it, or clear it. Used for the private budget and for a category budget. */
function AmountEditor({ id, label, current, busy, error, onSave }: { id: string; label: string; current: number | null; busy: boolean; error: string | null; onSave: (minor: number | null) => void }) {
  const [text, setText] = useState(current === null ? '' : plainRupees(current));
  const [problem, setProblem] = useState<string | null>(null);
  const { colors } = useTheme();
  const mode = budgetActionMode(current, text);
  function save() {
    if (text.trim() === '') return onSave(null);
    try {
      const minor = parseRupees(text);
      if (minor < 1) throw new Error('Enter an amount greater than zero.');
      setProblem(null);
      onSave(minor);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Enter an amount like 5000 or 5,000.50.');
    }
  }
  return (
    <View style={{ gap: spacing.sm }}>
      <NumericField kind="money" testID={`budget-input-${id}`} label={label} value={text} onChangeText={setText} error={problem ?? error ?? undefined} placeholder="5000" />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <View style={{ flexGrow: 1, flexBasis: 140, maxWidth: '100%', minWidth: 0 }}>
          {mode === 'remove' ? (
            <Pressable
              testID={`budget-save-${id}`}
              role="button"
              aria-label="Remove budget"
              aria-busy={busy}
              disabled={busy}
              onPress={save}
              style={{ minHeight: 48, paddingHorizontal: spacing.md + 4, borderRadius: radius.md, borderWidth: 1, borderColor: colors.statusErrorOnSurface, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.sm, opacity: busy ? 0.5 : 1 }}
            >
              <Icon name="close" color={colors.statusErrorOnSurface} size={16} />
              <AppText tone="error" style={{ fontWeight: '600' }}>
                Remove budget
              </AppText>
            </Pressable>
          ) : (
            <Button testID={`budget-save-${id}`} label="Save budget" loading={busy} disabled={mode === 'save-disabled'} onPress={save} />
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * The Budget tab. A budget is a PLAN, never a balance or a debt. It sets what you intend to spend against what has actually been spent:
 *   - the trip's overall budget (set in the trip's details) against what the trip has cost,
 *   - your PRIVATE budget (only you can see it) against what the trip has cost YOU,
 *   - category budgets (set by admins, visible to everyone) against shared spending in that category.
 * "What it cost you" = your private expenses + your share of shared expenses. What you paid up front and what you still owe are different things
 * and are shown apart. Repayments are never spending.
 */
export function BudgetTab({ details }: { details: TripDetails }) {
  const { trip } = details;
  const userId = useUserId();
  const { kind } = useTripKind(details);
  const solo = kind === 'solo';
  const expenses = useExpenses(trip.id);
  const categories = useExpenseCategories();
  const myBudget = useMyBudget(trip.id);
  const catBudgets = useCategoryBudgets(trip.id);
  const setMine = useSetMyBudget(trip.id);
  const setCat = useSetCategoryBudget(trip.id);
  const me = details.members.find((m) => m.userId !== null && m.userId === userId) ?? null;
  const isAdmin = me?.role === 'admin';
  const archived = trip.status === 'archived';
  const money = (m: number) => formatMoney(m, trip.currency);
  const [catKey, setCatKey] = useState<string | null>(null);

  const computed = useMemo(() => {
    if (!expenses.data || !me) return null;
    const shared = sharedLines(expenses.data);
    const mine = myLines(expenses.data, me.id);
    return { shared, mine, spending: mySpending(expenses.data, me.id) };
  }, [expenses.data, me]);

  if (expenses.isPending || categories.isPending) {
    return (
      <CardSkeleton testID="budget-loading" label="Loading your budget" lines={4} />
    );
  }
  if (!computed || !categories.data || expenses.error) {
    return (
      <Card>
        <Banner kind="error" testID="budget-error">
          {(expenses.error ?? categories.error)?.message ?? 'The budget could not be loaded.'}
        </Banner>
        <Button
          testID="budget-retry"
          label="Try again"
          variant="secondary"
          onPress={() => {
            void expenses.refetch();
            void categories.refetch();
          }}
        />
      </Card>
    );
  }

  const today = todayIso();
  // A solo trip's cost is simply everything; a group's trip cost is the shared total, and "mine" is separate.
  const tripLines = solo ? computed.mine : computed.shared;
  const tripSpent = tripLines.reduce((a, l) => a + l.costMinor, 0);
  const tripProgress = budgetProgress(trip.budgetMinor, tripSpent);
  const mineProgress = budgetProgress(myBudget.data ?? null, computed.spending.totalMinor);
  const time = timeSummary(tripLines, trip.startDate, trip.endDate, today);
  const rows = categoryBudgetRows(catBudgets.data ?? [], computed.shared);
  const nameOf = (id: string) => categories.data.find((c: ExpenseCategory) => c.id === id)?.name ?? 'Category';
  const chosen = catKey === null ? null : (categories.data.find((c: ExpenseCategory) => c.key === catKey) ?? null);
  const currentForChosen = chosen ? ((catBudgets.data ?? []).find((b) => b.categoryId === chosen.id)?.amountMinor ?? null) : null;

  return (
    <>
      <Card tone="strong" testID="budget-cost-card">
        <AppText variant="heading">{solo ? 'What this trip has cost' : 'What it has cost you'}</AppText>
        <AppText variant="eyebrow" tone="secondary">
          Your spending
        </AppText>
        <AppText variant="title" testID="budget-my-total">
          {money(computed.spending.totalMinor)}
        </AppText>
        {!solo && (
          <View style={{ gap: 2 }}>
            <AppText variant="small" tone="secondary" testID="budget-my-personal">{`Private expenses: ${money(computed.spending.personalMinor)}`}</AppText>
            <AppText variant="small" tone="secondary" testID="budget-my-share">{`Your share of shared expenses: ${money(computed.spending.sharedShareMinor)}`}</AppText>
            <AppText variant="small" tone="secondary" testID="budget-my-upfront">{`You paid ${money(computed.spending.paidUpfrontMinor)} up front for shared expenses. That is not your cost; see Balances for what you owe or are owed.`}</AppText>
          </View>
        )}
      </Card>

      <Card testID="budget-trip-card">
        <AppText variant="heading">{solo ? 'Trip budget' : 'Trip budget (shared)'}</AppText>
        <BudgetLine id="trip" label="Whole trip" p={tripProgress} money={money} note={trip.budgetMinor === null ? (isAdmin ? 'Set it in the trip details (Edit trip).' : 'An admin can set one in the trip details.') : undefined} />
      </Card>

      <Card testID="budget-mine-card">
        <AppText variant="heading">{solo ? 'Your own limit' : 'My private budget'}</AppText>
        <AppText variant="small" tone="secondary">
          {solo ? 'Optional. A personal limit for this trip.' : 'Only you can see this. It is compared with what the trip has cost you.'}
        </AppText>
        <BudgetLine id="mine" label="You" p={mineProgress} money={money} />
        {!archived && (
          <AmountEditor key={String(myBudget.data)} id="mine" label={`My budget (${trip.currency})`} current={myBudget.data ?? null} busy={setMine.isPending} error={setMine.error?.message ?? null} onSave={(minor) => setMine.mutate({ amountMinor: minor })} />
        )}
      </Card>

      {(rows.length > 0 || isAdmin) && (
        <Card testID="budget-category-card">
          <AppText variant="heading">Category budgets</AppText>
          <AppText variant="small" tone="secondary">
            Set by trip admins, compared with shared spending in each category.
          </AppText>
          {rows.length === 0 && (
            <AppText tone="secondary" testID="budget-category-none">
              No category budgets yet.
            </AppText>
          )}
          {rows.map((r) => (
            <BudgetLine key={r.categoryId} id={`cat-${r.categoryId}`} label={nameOf(r.categoryId)} p={r} money={money} />
          ))}
          {isAdmin && !archived && (
            <View style={{ gap: spacing.sm }}>
              <AppText variant="small" style={{ fontWeight: '700' }}>
                Set a category budget
              </AppText>
              <CategoryPicker label="Category" testID="budget-category" categories={categories.data} value={catKey} onChange={setCatKey} />
              {chosen && (
                <AmountEditor
                  key={`${chosen.key}-${String(currentForChosen)}`}
                  id="category"
                  label={`${chosen.name} budget (${trip.currency})`}
                  current={currentForChosen}
                  busy={setCat.isPending}
                  error={setCat.error?.message ?? null}
                  onSave={(minor) => setCat.mutate({ categoryKey: chosen.key, amountMinor: minor })}
                />
              )}
            </View>
          )}
        </Card>
      )}

      <Card testID="budget-time-card">
        <AppText variant="heading">Spending over time</AppText>
        {time.averagePerDayMinor !== null ? (
          <AppText testID="budget-average">{`About ${money(time.averagePerDayMinor)} a day during the trip (${time.daysElapsed} ${time.daysElapsed === 1 ? 'day' : 'days'} so far).`}</AppText>
        ) : (
          <AppText tone="secondary" testID="budget-average">
            The trip hasn&apos;t started yet, so there is no daily average.
          </AppText>
        )}
        {time.beforeMinor > 0 && <AppText variant="small" tone="secondary" testID="budget-before">{`Before the trip: ${money(time.beforeMinor)}`}</AppText>}
        {time.afterMinor > 0 && <AppText variant="small" tone="secondary" testID="budget-after">{`After the trip: ${money(time.afterMinor)}`}</AppText>}
        <AppText variant="small" tone="secondary">
          Everything counts in the totals, whenever it was spent. The daily average uses only the days of the trip.
        </AppText>
      </Card>
    </>
  );
}
