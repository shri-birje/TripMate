import { createElement, useMemo, useState, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { formatTenthsOfPercent, myLines, summarizeByCategory, type CategoryInsight, type TripDetails } from '@tripmate/core';
import { SlidingSegments } from '../../components/SlidingSegments';
import { useUserId } from '../auth/AuthProvider';
import { useTripKind } from './tripKindApi';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { donutTiles } from '../../lib/donut';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import { useWindowDimensions } from 'react-native';
import { categoryColor, categoryIconName } from './chartColors';
import { useExpenseCategories, useExpenses } from './expenseApi';
import { WRAPS } from './RepaymentParts';
import { InsightsSkeleton } from '../../components/skeletons';

const RING = 200; // donut outer diameter
const THICKNESS = 36; // thick ring: the centre total stays readable and the segments read at a glance
const TILES = 240;

/**
 * Insights: a read-only look at where the trip's money went, by category. It re-adds the same expenses the Expenses tab lists (deleted ones
 * left out, each amount counted once) and draws them as bars and a donut. Nothing here writes anything or changes any figure, so it works the
 * same on an archived trip. If the expenses or the categories could not be read, it says so instead of showing partial totals.
 */
export function InsightsTab({ details }: { details: TripDetails }) {
  const { trip } = details;
  const expenses = useExpenses(trip.id);
  const categories = useExpenseCategories();
  const userId = useUserId();
  const { kind } = useTripKind(details);
  const solo = kind === 'solo';
  const [view, setView] = useState<'shared' | 'mine'>('shared');
  const meId = details.members.find((m) => m.userId !== null && m.userId === userId)?.id ?? null;
  const showMine = view === 'mine' && !solo && meId !== null;
  // Shared Insights never include anyone's private expenses. "Mine" is my private expenses plus MY SHARE of shared ones (repayments are never spending).
  const insights = useMemo(() => {
    if (!expenses.data || !categories.data) return null;
    if (showMine) return summarizeByCategory(myLines(expenses.data, meId!).map((l) => ({ categoryId: l.categoryId, amountMinor: l.costMinor, deleted: false })), categories.data);
    return summarizeByCategory(expenses.data.filter((e) => e.scope !== 'personal'), categories.data);
  }, [expenses.data, categories.data, showMine, meId]);

  if (expenses.isPending || categories.isPending) {
    return (
      <InsightsSkeleton testID="insights-loading" label="Loading insights" />
    );
  }
  if (!insights) {
    const failed = expenses.error ?? categories.error;
    return (
      <Card>
        <Banner kind="error" testID="insights-error">
          {failed?.message ?? 'Insights could not be loaded.'}
        </Banner>
        <Button
          testID="insights-retry"
          label="Try again"
          variant="secondary"
          onPress={() => {
            void expenses.refetch();
            void categories.refetch();
          }}
          loading={expenses.isFetching || categories.isFetching}
        />
      </Card>
    );
  }

  const money = (minor: number) => formatMoney(minor, trip.currency);
  if (insights.expenseCount === 0) {
    return (
      <>
      {!solo && (
        <SlidingSegments<'shared' | 'mine'>
          label="Whose spending"
          testIDPrefix="insights-view"
          value={view}
          onChange={setView}
          options={[
            { value: 'shared', label: 'Whole trip' },
            { value: 'mine', label: 'My spending' },
          ]}
        />
      )}
      <Card>
        <AppText variant="heading" testID="insights-empty-title">
          No spending to show yet
        </AppText>
        <AppText tone="secondary" testID="insights-empty">
          Once expenses are added, you will see where the money went, by category.
        </AppText>
      </Card>
      </>
    );
  }
  const switcher = !solo && (
    <SlidingSegments<'shared' | 'mine'>
      label="Whose spending"
      testIDPrefix="insights-view"
      value={view}
      onChange={setView}
      options={[
        { value: 'shared', label: 'Whole trip' },
        { value: 'mine', label: 'My spending' },
      ]}
    />
  );
  return (
    <>
      {switcher}
      <SummaryCard total={money(insights.totalMinor)} count={insights.expenseCount} categoryCount={insights.categories.length} />
      <TwoUp>
        <DonutCard items={insights.categories} total={money(insights.totalMinor)} money={money} />
        <BarsCard items={insights.categories} money={money} />
      </TwoUp>
    </>
  );
}

/** Side by side from desktop width, stacked below it. */
export function TwoUp({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const wide = width >= 1024;
  return <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: 'stretch', gap: spacing.md }}>{(Array.isArray(children) ? children : [children]).map((c, i) => <View key={i} style={{ flex: wide ? 1 : undefined, minWidth: 0 }}>{c}</View>)}</View>;
}

export function SummaryCard({ total, count, categoryCount }: { total: string; count: number; categoryCount: number }) {
  const cell = (label: string, value: string, id: string) => (
    <View style={{ flex: 1, minWidth: 110, gap: 2 }}>
      <AppText variant="eyebrow" tone="secondary">
        {label}
      </AppText>
      <AppText variant="heading" testID={id} style={WRAPS}>
        {value}
      </AppText>
    </View>
  );
  return (
    <Card tone="strong" testID="insights-summary">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
        {cell('Total spent', total, 'insights-total')}
        {cell('Expenses', String(count), 'insights-count')}
        {cell('Categories', String(categoryCount), 'insights-categories')}
      </View>
    </Card>
  );
}

export function BarsCard({ items, money }: { items: CategoryInsight[]; money: (m: number) => string }) {
  const { colors, scheme } = useTheme();
  const max = Math.max(...items.map((i) => i.totalMinor), 1);
  return (
    <Card>
      <View style={{ gap: 2 }}>
        <AppText variant="heading">Spending by category</AppText>
        <AppText variant="small" tone="secondary">
          The longest bar is the category with the most spending.
        </AppText>
      </View>
      <View style={{ gap: spacing.md }} testID="insights-bars" role="list">
        {items.map((c) => {
          const color = categoryColor(c.key, c.colorIndex, scheme);
          const pct = Math.max(2, Math.round((c.totalMinor / max) * 100)); // a tiny category still gets a visible sliver
          return (
            <View key={c.key} role="listitem" testID={`insights-bar-${c.key}`} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Icon name={categoryIconName(c.icon)} color={color} size={20} />
                <AppText style={[{ flex: 1, minWidth: 0, fontWeight: '600' }, WRAPS]} testID={`insights-bar-name-${c.key}`}>
                  {c.name}
                </AppText>
                <AppText style={{ fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 0 }} testID={`insights-bar-amount-${c.key}`}>
                  {money(c.totalMinor)}
                </AppText>
              </View>
              <View style={{ height: 10, borderRadius: 5, backgroundColor: colors.surface2, overflow: 'hidden' }}>
                <View testID={`insights-bar-fill-${c.key}`} style={{ width: `${pct}%`, height: 10, borderRadius: 5, backgroundColor: color }} />
              </View>
            </View>
          );
        })}
      </View>
    </Card>
  );
}

export function DonutCard({ items, total, money, subtitle = "How the trip's total divides between categories." }: { items: CategoryInsight[]; total: string; money: (m: number) => string; subtitle?: string }) {
  const { colors, scheme } = useTheme();
  const { width } = useWindowDimensions();
  const sideBySide = width >= 760 && width < 1024; // from 1024 the card sits in a half-width column, so it stacks again
  const tiles = useMemo(() => donutTiles(items.map((i) => i.tenthsOfPercent), TILES), [items]);
  const mid = RING / 2 - THICKNESS / 2; // radius of the ring's centre line
  const arc = (2 * Math.PI * mid) / TILES + 1.5; // tile length along the ring, with a little overlap so no gaps show
  const summary = items.map((c) => `${c.name} ${money(c.totalMinor)}, ${formatTenthsOfPercent(c.tenthsOfPercent)}`).join('; ');
  return (
    <Card>
      <View style={{ gap: 2 }}>
        <AppText variant="heading">Share of spending</AppText>
        <AppText variant="small" tone="secondary">
          {subtitle}
        </AppText>
      </View>
      <View style={{ flexDirection: sideBySide ? 'row' : 'column', alignItems: sideBySide ? 'center' : 'stretch', gap: spacing.lg }}>
        <View style={{ alignItems: 'center' }}>
          <View testID="insights-donut" role="img" aria-label={`Donut chart of spending by category. Total ${total}. ${summary}`} style={{ width: RING, height: RING }}>
            {Platform.OS === 'web' ? (
              <View aria-hidden style={{ width: RING, height: RING }}>
                {createElement(
                  'svg',
                  { width: RING, height: RING, viewBox: `0 0 ${RING} ${RING}`, style: { display: 'block' } },
                  (() => {
                    const C = 2 * Math.PI * mid;
                    const gap = items.length > 1 ? 2.5 : 0;
                    let acc = 0;
                    return items.map((c) => {
                      const len = (c.tenthsOfPercent / 1000) * C;
                      const el = createElement('circle', {
                        key: c.key,
                        cx: RING / 2,
                        cy: RING / 2,
                        r: mid,
                        fill: 'none',
                        stroke: categoryColor(c.key, c.colorIndex, scheme),
                        strokeWidth: THICKNESS,
                        strokeDasharray: `${Math.max(len - gap, 0.5)} ${C - Math.max(len - gap, 0.5)}`,
                        strokeDashoffset: -acc,
                        transform: `rotate(-90 ${RING / 2} ${RING / 2})`,
                      });
                      acc += len;
                      return el;
                    });
                  })(),
                )}
              </View>
            ) : (
            <View aria-hidden style={{ width: RING, height: RING }}>
              {tiles.map((t, i) => {
                const rad = (t.angle * Math.PI) / 180;
                const cx = RING / 2 + mid * Math.sin(rad);
                const cy = RING / 2 - mid * Math.cos(rad);
                const item = items[t.segment]!;
                return (
                  <View
                    key={i}
                    style={{
                      position: 'absolute',
                      left: cx - arc / 2,
                      top: cy - THICKNESS / 2,
                      width: arc,
                      height: THICKNESS,
                      backgroundColor: categoryColor(item.key, item.colorIndex, scheme),
                      transform: [{ rotate: `${t.angle}deg` }],
                    }}
                  />
                );
              })}
            </View>
            )}
            <View style={{ position: 'absolute', left: THICKNESS, top: THICKNESS, width: RING - THICKNESS * 2, height: RING - THICKNESS * 2, alignItems: 'center', justifyContent: 'center' }}>
              <AppText variant="small" tone="secondary">
                Total
              </AppText>
              <AppText variant="heading" testID="insights-donut-total" numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 18, lineHeight: 24, textAlign: 'center' }}>
                {total}
              </AppText>
            </View>
          </View>
        </View>
        <View style={{ flex: sideBySide ? 1 : undefined, gap: spacing.sm }} testID="insights-legend" role="list">
          {items.map((c, i) => (
            <View
              key={c.key}
              role="listitem"
              testID={`insights-legend-${c.key}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingVertical: spacing.xs, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}
            >
              <View aria-hidden style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: categoryColor(c.key, c.colorIndex, scheme) }} />
              <AppText style={[{ flex: 1, minWidth: 0, fontWeight: '600' }, WRAPS]} testID={`insights-legend-name-${c.key}`}>
                {c.name}
              </AppText>
              <AppText style={{ fontVariant: ['tabular-nums'], flexShrink: 0 }} testID={`insights-legend-amount-${c.key}`}>{money(c.totalMinor)}</AppText>
              <AppText tone="secondary" style={{ minWidth: 52, textAlign: 'right', fontVariant: ['tabular-nums'], flexShrink: 0 }} testID={`insights-legend-percent-${c.key}`}>
                {formatTenthsOfPercent(c.tenthsOfPercent)}
              </AppText>
            </View>
          ))}
        </View>
      </View>
    </Card>
  );
}
