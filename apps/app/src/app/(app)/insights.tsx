import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { parseDateInput, periodRange, type CurrencyInsights, type PeriodKind, type SpendingMode } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Screen } from '../../components/Screen';
import { SlidingSegments } from '../../components/SlidingSegments';
import { UnderlineTabs } from '../../components/UnderlineTabs';
import { formatMoney } from '../../lib/format';
import { todayIso } from '../../lib/today';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useAccountInsights } from '../../features/trips/accountInsightsApi';
import { DateField } from '../../features/trips/DateField';
import { BarsCard, DonutCard, TwoUp } from '../../features/trips/InsightsTab';
import { WRAPS } from '../../features/trips/RepaymentParts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym.slice(5, 7)} ${ym.slice(0, 4)}`;

/**
 * Insights across ALL the person's trips (archived ones included while they still have access).
 *
 * Two modes. My spending (default): my private expenses plus my allocated share of shared expenses. Whole trips: each live shared expense once at its total, nobody's private expenses. Dated by each expense's own day. Other people's private
 * expenses are never readable, the whole trip's shared total is not "mine", repayments are not spending, deleted expenses are left out, and a
 * shared expense I paid counts only as my share. Different currencies are shown separately and never added together.
 * If any trip could not be read, no total is shown (a partial amount must never look like the real one) and Try again is offered.
 */
export default function AccountInsightsScreen() {
  const { colors } = useTheme();
  const [period, setPeriod] = useState<PeriodKind>('all');
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');

  const custom = useMemo(() => ({ from: parseDateInput(fromText) ?? '', to: parseDateInput(toText) ?? '' }), [fromText, toText]);
  const range = useMemo(() => periodRange(period, todayIso(), custom), [period, custom]);
  const [mode, setMode] = useState<SpendingMode>('mine');
  const options = useMemo(() => ({ range: range.ok ? range.range : { from: null, to: null }, tripId: null, mode }), [range, mode]);
  const state = useAccountInsights(options);

  const customIncomplete = period === 'custom' && !range.ok;

  return (
    <Screen>
      <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
        <AppText variant="title">Insights</AppText>
        <AppText variant="small" tone="secondary" testID="account-insights-definition">
          {mode === 'mine' ? 'Your private expenses plus your share of shared ones, by expense date. Repayments are not spending.' : 'Shared expenses of all your trips, by expense date. Repayments are not spending.'}
        </AppText>
      </View>

      <UnderlineTabs<PeriodKind>
        label="Period"
        testIDPrefix="account-insights-period"
        value={period}
        onChange={setPeriod}
        options={[
          { value: 'all', label: 'All time' },
          { value: 'month', label: 'This month' },
          { value: 'year', label: 'This year' },
          { value: 'custom', label: 'Custom' },
        ]}
      />
      {period === 'custom' && (
        <Card>
          <DateField testID="account-insights-from" label="From" value={fromText} onChangeText={setFromText} placeholder="DD/MM/YYYY" />
          <DateField testID="account-insights-to" label="To" value={toText} onChangeText={setToText} placeholder="DD/MM/YYYY" />
          {customIncomplete && fromText.length > 0 && toText.length > 0 && !range.ok && (
            <AppText variant="small" tone="error" testID="account-insights-range-error">
              {range.error}
            </AppText>
          )}
        </Card>
      )}

      <SlidingSegments<SpendingMode>
        label="Spending shown"
        testIDPrefix="account-insights-mode"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'mine', label: 'My spending' },
          { value: 'whole', label: 'Whole trips' },
        ]}
      />
      <AppText variant="small" tone="secondary" testID="account-insights-mode-note">
        {mode === 'mine' ? 'Your share of shared expenses plus your private expenses.' : 'Total of shared expenses across your trips, excluding anyone’s private expenses.'}
      </AppText>

      {customIncomplete ? (
        <AppText tone="secondary" testID="account-insights-custom-hint">
          Choose both dates to see your spending for that period.
        </AppText>
      ) : state.unavailable ? (
        <Card>
          <Banner kind="error" testID="account-insights-unavailable">
            Your trips could not be loaded, so your spending is not available right now.
          </Banner>
          <Button testID="account-insights-retry" label="Try again" variant="secondary" onPress={state.retry} loading={state.retrying} />
        </Card>
      ) : !state.coverage.complete ? (
        state.loading ? (
          <AppText tone="secondary" testID="account-insights-loading">
            Loading your spending…
          </AppText>
        ) : (
          <Card>
            <Banner kind="error" testID="account-insights-incomplete">
              {`We couldn't read ${state.coverage.failed} of ${state.coverage.failed + state.coverage.loaded} ${state.coverage.failed + state.coverage.loaded === 1 ? 'trip' : 'trips'}, so your total isn't shown. A partial amount would be misleading.`}
            </Banner>
            <Button testID="account-insights-retry" label="Try again" variant="secondary" onPress={state.retry} loading={state.retrying} />
          </Card>
        )
      ) : state.loading || !state.result ? (
        <AppText tone="secondary" testID="account-insights-loading">
          Loading your spending…
        </AppText>
      ) : state.result.currencies.length === 0 ? (
        <Card>
          <AppText variant="heading" testID="account-insights-empty-title">
            No spending to show
          </AppText>
          <AppText tone="secondary" testID="account-insights-empty">
            {state.trips.length === 0 ? 'Once you are on a trip and add or share expenses, your spending appears here.' : 'You have no spending in this period. Try another period.'}
          </AppText>
        </Card>
      ) : (
        state.result.currencies.map((c) => <CurrencyGroup key={c.currency} data={c} mode={mode} showName={state.result!.currencies.length > 1} colors={colors} />)
      )}
    </Screen>
  );
}

function CurrencyGroup({ data, mode, showName, colors }: { data: CurrencyInsights; mode: SpendingMode; showName: boolean; colors: ReturnType<typeof useTheme>['colors'] }) {
  const money = (m: number) => formatMoney(m, data.currency);
  const c = data.currency;
  const stat = (label: string, value: string, id: string) => (
    <View style={{ flex: 1, minWidth: 96, gap: 2, padding: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      <AppText variant="eyebrow" tone="secondary">
        {label}
      </AppText>
      <AppText variant="heading" testID={`${id}-${c}`} style={WRAPS}>
        {value}
      </AppText>
    </View>
  );
  const maxMonth = Math.max(...data.months.map((m) => m.totalMinor), 1);
  return (
    <>
      {showName && (
        <AppText variant="heading" testID={`account-insights-currency-${c}`}>
          {mode === 'mine' ? `Your spending in ${c}` : `Group expenditure in ${c}`}
        </AppText>
      )}
      <View testID={`account-insights-summary-${c}`} style={{ gap: spacing.sm }}>
        <View style={{ backgroundColor: colors.primary, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.xs }}>
          <AppText variant="eyebrow" style={{ color: colors.onPrimary, opacity: 0.8 }}>
            {mode === 'mine' ? 'Your spending' : 'Total group expenditure'}
          </AppText>
          <AppText
            variant="display"
            testID={`account-insights-total-${c}`}
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[{ color: colors.onPrimary, fontSize: 40, lineHeight: 48, fontVariant: ['tabular-nums', 'lining-nums'] }, WRAPS]}
          >
            {money(data.totalMinor)}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {stat(data.tripCount === 1 ? 'Trip' : 'Trips', String(data.tripCount), 'account-insights-trips')}
          {stat('Expenses', String(data.expenseCount), 'account-insights-count')}
          {stat('Avg / trip', money(data.averagePerTripMinor), 'account-insights-average')}
        </View>
        <AppText variant="small" tone="secondary" testID={`account-insights-average-note-${c}`}>
          {mode === 'mine' ? 'Average is over trips with spending in this period.' : 'Average is over trips with shared expenses in this period.'}
        </AppText>
      </View>
      <TwoUp>
        <DonutCard items={data.categories} total={money(data.totalMinor)} money={money} subtitle="By category." />
        <BarsCard items={data.categories} money={money} />
      </TwoUp>

      <Card testID={`account-insights-months-${c}`}>
        <View style={{ gap: 2 }}>
          <AppText variant="heading">Monthly trend</AppText>
          <AppText variant="small" tone="secondary">
            Spending by month.
          </AppText>
        </View>
        <View style={{ gap: spacing.sm }} role="list">
          {data.months.map((m) => (
            <View key={m.month} role="listitem" testID={`account-insights-month-${c}-${m.month}`} style={{ gap: 4 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
                <AppText style={{ fontWeight: '600' }}>{monthLabel(m.month)}</AppText>
                <AppText style={{ fontWeight: '600', flexShrink: 0, fontVariant: ['tabular-nums'] }} testID={`account-insights-month-amount-${c}-${m.month}`}>
                  {money(m.totalMinor)}
                </AppText>
              </View>
              <View style={{ height: 10, borderRadius: 5, backgroundColor: colors.surface2, overflow: 'hidden' }}>
                <View style={{ width: `${m.totalMinor === 0 ? 0 : Math.max(2, Math.round((m.totalMinor / maxMonth) * 100))}%`, height: 10, borderRadius: 5, backgroundColor: colors.primaryText }} />
              </View>
            </View>
          ))}
        </View>
      </Card>

    </>
  );
}
