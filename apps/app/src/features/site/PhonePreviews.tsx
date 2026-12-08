import { createElement, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { dayHeadingLong, formatDateRange, type Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Avatar } from '../../components/Avatar';
import { Brand } from '../../components/Brand';
import { Card } from '../../components/Card';
import { Icon, type IconName } from '../../components/Icon';
import { todayIso } from '../../lib/today';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { Pill } from '../trips/BalancesView';
import { categoryColor } from '../trips/chartColors';
import { PaymentDirection, RepaymentStatusChip } from '../trips/RepaymentParts';
import { TripCard } from '../trips/TripCard';

/**
 * Static previews of the real app screens for the public website, built from the app's own components (TripCard, Card, Avatar, the
 * repayment status chips ...) and its tokens, with FICTIONAL sample data (made-up people and trips). Nothing here reads or writes real
 * data, and nothing inside a preview can be focused or pressed: the tabs, segments and buttons are drawn copies, so keyboard users move
 * straight past a preview, which is announced as one image with a description.
 */

/** Plain calendar-day arithmetic on ISO dates (no time zones involved). */
function plusDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Sample trips, dated relative to today so each one is really in the status it is shown under. */
function sampleTrip(id: string, name: string, destination: string, startOffset: number, endOffset: number, memberCount: number, budgetMinor: number | null, currency: string, coverKey: string): Trip {
  const today = todayIso();
  return { id, name, destination, startDate: plusDays(today, startOffset), endDate: plusDays(today, endOffset), currency, budgetMinor, memberCount, coverKey, status: 'active' } as unknown as Trip;
}

const SCREEN_W = 390;
const SCREEN_H = 844;
const BEZEL = 12;
export const PHONE_W = SCREEN_W + BEZEL * 2;
export const PHONE_H = SCREEN_H + BEZEL * 2;

type NavItem = 'home' | 'insights';

/**
 * A phone: a dark bezel with rounded corners and a speaker notch around the screen, so the previews read as devices in both themes.
 * The screen holds the app's bottom navigation (Home, Insights, the Create button, Archived, Profile) with `active` marked. Scaled as one piece.
 */
export function PhoneFrame({ scale, children, label, active = 'home' }: { scale: number; children: ReactNode; label: string; active?: NavItem }) {
  const { colors, scheme } = useTheme();
  const bezel = scheme === 'dark' ? colors.surface2 : colors.textPrimary;
  const edge = scheme === 'dark' ? colors.textSecondary : colors.textPrimary;
  const item = (n: IconName, text: string, on: boolean) => (
    <View key={text} style={{ alignItems: 'center', gap: 2, width: 64 }}>
      {on && <View style={{ position: 'absolute', top: -10, width: 28, height: 3, borderRadius: 2, backgroundColor: colors.primaryText }} />}
      <Icon name={n} color={on ? colors.primaryText : colors.textSecondaryOnSurface} />
      <AppText variant="small" style={{ fontSize: 11, fontWeight: on ? '700' : '600', color: on ? colors.primaryText : colors.textSecondaryOnSurface }}>
        {text}
      </AppText>
    </View>
  );
  return (
    <View aria-label={label} role="img" testID="phone-frame" style={{ width: PHONE_W * scale, height: PHONE_H * scale }}>
      <View
        pointerEvents="none"
        aria-hidden
        style={{ width: PHONE_W, height: PHONE_H, transform: [{ scale }], transformOrigin: 'top left', backgroundColor: bezel, borderRadius: 52, borderWidth: 1.5, borderColor: edge, padding: BEZEL - 1.5 }}
      >
        <View style={{ width: SCREEN_W, height: SCREEN_H, backgroundColor: colors.background, borderRadius: 40, overflow: 'hidden' }}>
          {/* the page ends where the navigation begins: nothing can show beneath it or past the rounded corners */}
          <View style={{ height: SCREEN_H - 74, overflow: 'hidden', paddingHorizontal: spacing.md, paddingTop: spacing.xl + spacing.md, gap: spacing.md }}>{children}</View>
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 74, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingBottom: 8 }}>
            {item('home', 'Home', active === 'home')}
            {item('insights', 'Insights', active === 'insights')}
            <View style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="plus" color={colors.onPrimary} />
            </View>
            {item('archive', 'Archived', false)}
            {item('user', 'Profile', false)}
          </View>
          {/* speaker notch */}
          <View style={{ position: 'absolute', top: 10, alignSelf: 'center', width: 92, height: 24, borderRadius: 12, backgroundColor: bezel }} />
        </View>
      </View>
    </View>
  );
}

/** A drawn copy of the app's underline tabs (UnderlineTabs): the chosen label bold with the green bar under it. `before` shows the scroll-back arrow. */
function Tabs({ labels, active, before = false, after = false }: { labels: readonly string[]; active: string; before?: boolean; after?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'stretch', overflow: 'hidden' }}>
      {before && (
        <View style={{ justifyContent: 'center', paddingRight: 4, transform: [{ rotate: '90deg' }] }}>
          <Icon name="chevron" color={colors.textSecondary} size={18} />
        </View>
      )}
      {labels.map((l) => {
        const on = l === active;
        return (
          <View key={l} style={{ minHeight: 44, paddingHorizontal: 11, justifyContent: 'center' }}>
            <AppText style={{ fontSize: 14, fontWeight: on ? '700' : '600', color: on ? colors.textPrimary : colors.textSecondary }}>{l}</AppText>
            {on && <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, borderRadius: 2, backgroundColor: colors.primaryText }} />}
          </View>
        );
      })}
      {after && (
        <View style={{ justifyContent: 'center', paddingLeft: 2, transform: [{ rotate: '-90deg' }] }}>
          <Icon name="chevron" color={colors.textSecondary} size={18} />
        </View>
      )}
    </View>
  );
}

/** A drawn copy of the app's sliding segments (SlidingSegments): a tonal track with the chosen option filled. */
function Segments({ options, active, fill = false, compact = false }: { options: readonly { label: string; count?: number }[]; active: string; fill?: boolean; compact?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', padding: 4, gap: 2, borderRadius: radius.md + 4, backgroundColor: colors.surface2 }}>
      {options.map((o) => {
        const on = o.label === active;
        return (
          <View key={o.label} style={{ flex: fill ? 1 : undefined, minHeight: 40, paddingHorizontal: compact ? 3 : 10, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.primary : 'transparent' }}>
            <AppText style={{ fontSize: compact ? 12 : 14, fontWeight: on ? '700' : '600', color: on ? colors.onPrimary : colors.textPrimary }} numberOfLines={1}>
              {o.label}
              {o.count !== undefined && <AppText style={{ fontSize: compact ? 12 : 14, fontWeight: '600', opacity: 0.8, color: on ? colors.onPrimary : colors.textPrimary }}>{`${compact ? ' ' : '  '}${o.count}`}</AppText>}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

/** A drawn copy of a primary or secondary Button. */
function FakeButton({ label, secondary = false }: { label: string; secondary?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ minHeight: 46, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, backgroundColor: secondary ? colors.surface : colors.primary, borderWidth: secondary ? 1 : 0, borderColor: colors.border }}>
      <AppText style={{ fontWeight: '700', color: secondary ? colors.textPrimary : colors.onPrimary }}>{label}</AppText>
    </View>
  );
}

const TRIP_TABS = ['Expenses', 'Balances', 'Repayments', 'Insights', 'Budget'] as const;

/** The top of a trip's Expenses page: Back to trip, the title and the tab row (scrolled so the chosen tab is in view, as in the app). */
function TripPageTop({ active }: { active: (typeof TRIP_TABS)[number] }) {
  // three labels at a time so each is shown whole; the window slides so the chosen tab is always fully in view
  const late = active === 'Insights' || active === 'Budget';
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText tone="brand" style={{ fontWeight: '600' }}>
        ← Back to trip
      </AppText>
      <AppText variant="title">Expenses</AppText>
      <Tabs labels={late ? TRIP_TABS.slice(2) : TRIP_TABS.slice(0, 3)} active={active} before={late} after={!late} />
    </View>
  );
}

const GOA = { id: 'sample-goa', name: 'Goa Beach Week', start: -3 } as const;

export function HomePreview({ scale }: { scale: number }) {
  const { colors } = useTheme();
  const soft = { color: colors.onPrimary, opacity: 0.8 } as const;
  return (
    <PhoneFrame scale={scale} label="Preview of the TripMate Home screen: the trip list with cover photos and a spending summary, using sample data">
      <View style={{ gap: spacing.xs }}>
        <Brand />
        <AppText variant="title">Hello, Asha</AppText>
      </View>
      <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface }}>
        <Icon name="search" color={colors.textSecondaryOnSurface} size={20} />
        <AppText style={{ color: colors.textSecondaryOnSurface }}>Search trips</AppText>
      </View>
      <View style={{ backgroundColor: colors.primary, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm }}>
        <View style={{ gap: 2 }}>
          <AppText variant="small" style={soft}>
            {GOA.name}
          </AppText>
          <AppText variant="heading" style={{ color: colors.onPrimary }}>
            You&apos;ve spent ₹10,700
          </AppText>
          <AppText variant="small" style={soft}>
            ₹1,300 left of your budget (89% used)
          </AppText>
        </View>
        <View style={{ height: 1, backgroundColor: colors.onPrimary, opacity: 0.22 }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Icon name="check" color={colors.onPrimary} size={20} />
          <AppText style={{ fontWeight: '600', color: colors.onPrimary }}>You&apos;re all caught up.</AppText>
        </View>
      </View>
      <Tabs labels={['All', 'Completed', 'Ongoing', 'Upcoming']} active="All" />
      <TripCard trip={sampleTrip(GOA.id, GOA.name, 'Goa', GOA.start, 4, 4, 6000000, 'INR', 'beach-2')} />
      <TripCard trip={sampleTrip('sample-london', 'London Long Weekend', 'London', 24, 27, 3, 150000, 'GBP', 'city-2')} />
      <TripCard trip={sampleTrip('sample-munnar', 'Munnar Tea Hills', 'Munnar, Kerala', -40, -37, 2, null, 'INR', 'plantation-1')} />
    </PhoneFrame>
  );
}

// category order and icons follow the app's categories: transportation 0, accommodation 1, food 2, shopping 3, activities 4
const DAYS = [
  {
    offset: 0,
    total: '₹25,900',
    rows: [
      { title: 'Airport taxi', cat: 'Transportation', ci: 0, icon: 'bus', paid: 'Paid by Asha', amt: '₹1,900' },
      { title: 'Beach villa, 4 nights', cat: 'Accommodation', ci: 1, icon: 'bed', paid: 'Paid by Meera and Ravi', amt: '₹24,000' },
    ],
  },
  {
    offset: 1,
    total: '₹6,420',
    rows: [
      { title: 'Seafood dinner', cat: 'Food', ci: 2, icon: 'utensils', paid: 'Paid by Meera', amt: '₹3,420' },
      { title: 'Kayaking tour', cat: 'Activities', ci: 4, icon: 'ticket', paid: 'Paid by Asha', amt: '₹3,000' },
    ],
  },
  {
    offset: 2,
    total: '₹8,080',
    rows: [
      { title: 'Spice market snacks', cat: 'Food', ci: 2, icon: 'utensils', paid: 'Paid by Kabir', amt: '₹2,180' },
      { title: 'Scooter hire and fuel', cat: 'Transportation', ci: 0, icon: 'bus', paid: 'Paid by Meera and Asha', amt: '₹5,900' },
    ],
  },
] as const;

/** A trip's expenses grouped by day, as in the app (sample data: every row is listed, 25,900 + 6,420 + 8,080 = 40,400, and who paid matches the Balances preview). */
export function ExpensesPreview({ scale }: { scale: number }) {
  const { colors, scheme } = useTheme();
  const start = plusDays(todayIso(), GOA.start);
  return (
    <PhoneFrame scale={scale} label="Preview of the TripMate Expenses screen: shared expenses grouped by day, using sample data">
      <TripPageTop active="Expenses" />
      <Segments options={[{ label: 'Shared' }, { label: 'Only me' }]} active="Shared" fill />
      <FakeButton label="Add expense" />
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        6 expenses · ₹40,400 in total
      </AppText>
      {DAYS.map((d, n) => {
        const iso = plusDays(start, d.offset);
        return (
          <View key={iso} style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, overflow: 'hidden' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.md }}>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText style={{ fontWeight: '600' }}>{`Day ${n + 1}`}</AppText>
                <AppText variant="small" tone="secondary">
                  {dayHeadingLong(iso)}
                </AppText>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 2 }}>
                <AppText style={{ fontWeight: '600' }}>{d.total}</AppText>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                  <AppText variant="small" tone="brand" style={{ fontWeight: '600' }}>
                    Collapse
                  </AppText>
                  <View style={{ transform: [{ rotate: '180deg' }] }}>
                    <Icon name="chevron" color={colors.primaryText} size={18} />
                  </View>
                </View>
              </View>
            </View>
            {d.rows.map((r) => {
              const tint = categoryColor(r.cat, r.ci, scheme);
              return (
                <View key={r.title} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm + 4, paddingVertical: spacing.sm + 2, paddingHorizontal: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: `${tint}26`, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name={r.icon} color={tint} size={19} />
                  </View>
                  <View style={{ flex: 1, gap: 1 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
                      <AppText style={{ fontWeight: '600', flex: 1 }}>{r.title}</AppText>
                      <AppText style={{ fontWeight: '600' }}>{r.amt}</AppText>
                    </View>
                    <AppText variant="small" tone="secondary">{`${r.cat} · ${formatDateRange(iso, iso)}`}</AppText>
                    <AppText variant="small" tone="secondary">{`${r.paid} · Shared`}</AppText>
                  </View>
                </View>
              );
            })}
          </View>
        );
      })}
    </PhoneFrame>
  );
}

/** Who owes whom and the suggested payments (sample data that adds up: +15,460 - 2,240 - 5,300 - 7,920 = 0). */
export function BalancesPreview({ scale }: { scale: number }) {
  const { colors } = useTheme();
  const people = [
    { name: 'Meera', kind: 'owed', amount: '₹15,460', paid: '₹25,560', share: '₹10,100' },
    { name: 'Asha', you: true, kind: 'owes', amount: '₹2,240', paid: '₹7,860', share: '₹10,100' },
    { name: 'Ravi', kind: 'owes', amount: '₹5,300', paid: '₹4,800', share: '₹10,100' },
    { name: 'Kabir', guest: true, kind: 'owes', amount: '₹7,920', paid: '₹2,180', share: '₹10,100' },
  ] as const;
  return (
    <PhoneFrame scale={scale} label="Preview of the TripMate Balances screen: who owes whom and suggested payments, using sample data">
      <TripPageTop active="Balances" />
      <Card>
        <View style={{ gap: 2 }}>
          <AppText variant="heading">Who owes whom</AppText>
          <AppText variant="small" tone="secondary">
            Paid minus share, adjusted by confirmed repayments.
          </AppText>
        </View>
        <View>
          {people.map((p, i) => {
            const c = p.kind === 'owed' ? colors.statusOkOnSurface : colors.statusErrorOnSurface;
            return (
              <View key={p.name} style={{ gap: 4, paddingVertical: spacing.sm, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 }}>
                  <Avatar name={p.name} size={36} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText style={{ fontWeight: '700' }}>{p.name}</AppText>
                    {'you' in p && <Pill label="You" tone="neutral" />}
                    {'guest' in p && <Pill label="Guest" tone="neutral" />}
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <View style={{ transform: [{ rotate: p.kind === 'owed' ? '135deg' : '-45deg' }] }}>
                        <Icon name="arrowRight" color={c} size={15} />
                      </View>
                      <AppText variant="small" style={{ color: c, fontWeight: '700' }}>
                        {p.kind === 'owed' ? 'Is owed' : 'Owes'}
                      </AppText>
                    </View>
                    <AppText variant="heading" style={{ color: c, fontSize: 17 }}>
                      {p.amount}
                    </AppText>
                  </View>
                </View>
                <AppText variant="small" tone="secondary">{`Paid ${p.paid}  ·  Share ${p.share}`}</AppText>
              </View>
            );
          })}
        </View>
      </Card>
      <Card tone="strong" accent>
        <View style={{ alignSelf: 'flex-start', paddingHorizontal: spacing.sm + 2, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.primary }}>
          <AppText variant="small" style={{ fontSize: 11, lineHeight: 15, fontWeight: '700', letterSpacing: 0.6, color: colors.onPrimary }}>
            ONLY YOU
          </AppText>
        </View>
        <View style={{ gap: spacing.xs }}>
          <AppText variant="heading">My Suggested Payments</AppText>
          <AppText variant="small" tone="secondary">
            What you personally should pay or receive.
          </AppText>
        </View>
        <View style={{ gap: spacing.sm, padding: spacing.sm + 2, borderRadius: radius.md, backgroundColor: colors.surface }}>
          <AppText variant="heading" tone="warn" style={{ fontSize: 17 }}>
            You pay Meera ₹2,240
          </AppText>
          <AppText variant="small" tone="warn">
            Awaiting confirmation: ₹2,240 (with Meera)
          </AppText>
          <FakeButton label="Record payment" secondary />
        </View>
      </Card>
    </PhoneFrame>
  );
}

/** Repayments: record one, see what is waiting on others, and the full list under status filters (sample data). */
export function RepaymentsPreview({ scale }: { scale: number }) {
  return (
    <PhoneFrame scale={scale} label="Preview of the TripMate Repayments screen: a payment waiting for confirmation and the payment list, using sample data">
      <TripPageTop active="Repayments" />
      <Card>
        <FakeButton label="Record repayment" />
        <AppText variant="small" tone="secondary">
          Record money you have already paid outside TripMate.
        </AppText>
      </Card>
      <Card tone="strong" accent>
        <AppText variant="heading">Waiting on others</AppText>
        <View style={{ gap: spacing.xs }}>
          <AppText variant="small" style={{ fontWeight: '700' }}>
            Waiting for others
          </AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <AppText variant="small" tone="secondary" style={{ flex: 1 }}>
              You recorded ₹2,240 to Meera. Waiting for Meera to confirm.
            </AppText>
            <AppText tone="brand" style={{ fontWeight: '700', paddingHorizontal: spacing.sm }}>
              Open
            </AppText>
          </View>
        </View>
      </Card>
      <Card>
        <AppText variant="heading">All payments</AppText>
        <Segments compact fill options={[{ label: 'Pending', count: 1 }, { label: 'Confirmed', count: 0 }, { label: 'Rejected', count: 0 }, { label: 'Cancelled', count: 0 }]} active="Pending" />
        <View style={{ gap: spacing.xs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <RepaymentStatusChip status="pending" />
            <AppText variant="heading" style={{ fontSize: 18 }}>
              ₹2,240
            </AppText>
          </View>
          <PaymentDirection from="Asha" to="Meera" />
          <AppText variant="small" tone="secondary">
            UPI · recorded today
          </AppText>
        </View>
      </Card>
    </PhoneFrame>
  );
}

// "Your spending" in INR over two trips: 7,600 + 4,300 + 2,900 + 2,400 = 17,200 = 10,700 (Goa, as on Home) + 6,500 (Munnar); 2 trips, 12 expenses, 17,200 / 2 = 8,600
const TOTAL_MINOR = 17200;
const SLICES = [
  { minor: 7600, name: 'Accommodation', amt: '₹7,600' },
  { minor: 4300, name: 'Food', amt: '₹4,300' },
  { minor: 2900, name: 'Transportation', amt: '₹2,900' },
  { minor: 2400, name: 'Activities', amt: '₹2,400' },
].map((s) => ({ ...s, pct: s.minor / TOTAL_MINOR }));

/** Account-wide Insights (sample data), drawn with the app's chart palette. */
export function InsightsPreview({ scale }: { scale: number }) {
  const { colors, scheme } = useTheme();
  const palette = [categoryColor('a', 1, scheme), categoryColor('f', 2, scheme), categoryColor('t', 0, scheme), categoryColor('x', 4, scheme)];
  const D = 150;
  const R = 58;
  const T = 24;
  const C = 2 * Math.PI * R;
  let acc = 0;
  const stat = (label: string, value: string) => (
    <View style={{ flex: 1, gap: 2, padding: spacing.sm + 2, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      <AppText variant="eyebrow" tone="secondary">
        {label}
      </AppText>
      <AppText variant="heading">{value}</AppText>
    </View>
  );
  return (
    <PhoneFrame scale={scale} active="insights" label="Preview of the TripMate Insights screen: spending across your trips by category, using sample data">
      <View style={{ gap: 2 }}>
        <AppText variant="title">Insights</AppText>
        <AppText variant="small" tone="secondary">
          Your private expenses plus your share of shared ones, by expense date. Repayments are not spending.
        </AppText>
      </View>
      <Tabs labels={['All time', 'This month', 'This year', 'Custom']} active="All time" />
      <Segments options={[{ label: 'My spending' }, { label: 'Whole trips' }]} active="My spending" fill />
      <View style={{ backgroundColor: colors.primary, borderRadius: radius.lg, padding: spacing.md, gap: 2 }}>
        <AppText variant="eyebrow" style={{ color: colors.onPrimary, opacity: 0.8 }}>
          Your spending
        </AppText>
        <AppText variant="display" style={{ color: colors.onPrimary, fontSize: 34, lineHeight: 40 }}>
          ₹17,200
        </AppText>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {stat('Trips', '2')}
        {stat('Expenses', '12')}
        {stat('Avg / trip', '₹8,600')}
      </View>
      <Card>
        <View style={{ gap: 2 }}>
          <AppText variant="heading">Share of spending</AppText>
          <AppText variant="small" tone="secondary">
            By category.
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <View style={{ width: D, height: D, alignItems: 'center', justifyContent: 'center' }}>
            {Platform.OS === 'web' &&
              createElement(
                'svg',
                { width: D, height: D, viewBox: `0 0 ${D} ${D}`, style: { position: 'absolute' }, 'aria-hidden': true },
                SLICES.map((s, i) => {
                  const len = s.pct * C;
                  const el = createElement('circle', { key: s.name, cx: D / 2, cy: D / 2, r: R, fill: 'none', stroke: palette[i], strokeWidth: T, strokeDasharray: `${Math.max(0, len - 3)} ${C - len + 3}`, strokeDashoffset: -acc, transform: `rotate(-90 ${D / 2} ${D / 2})` });
                  acc += len;
                  return el;
                }),
              )}
            <AppText variant="small" tone="secondary">
              Total
            </AppText>
            <AppText style={{ fontWeight: '700' }}>₹17,200</AppText>
          </View>
          <View style={{ flex: 1, gap: spacing.sm }}>
            {SLICES.map((s, i) => (
              <View key={s.name} style={{ gap: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: palette[i] }} />
                  <AppText variant="small" style={{ fontWeight: '600' }}>
                    {s.name}
                  </AppText>
                </View>
                <AppText variant="small" tone="secondary" style={{ paddingLeft: 16 }}>{`${s.amt} · ${Math.round(s.pct * 100)}%`}</AppText>
              </View>
            ))}
          </View>
        </View>
      </Card>
    </PhoneFrame>
  );
}

/** A budget line as in the Budget tab: label, spent of budget, a bar, and the state in words. */
function BudgetLine({ label, spent, percent, left, warn = false }: { label: string; spent: string; percent: number; left: string; warn?: boolean }) {
  const { colors } = useTheme();
  const c = warn ? colors.statusWarnOnSurface : colors.primaryText;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <AppText style={{ fontWeight: '700' }}>{label}</AppText>
        <AppText style={{ fontWeight: '700' }}>{spent}</AppText>
      </View>
      <View style={{ height: 10, borderRadius: 5, backgroundColor: colors.surface2, overflow: 'hidden' }}>
        <View style={{ width: `${percent}%`, height: 10, borderRadius: 5, backgroundColor: c }} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name={warn ? 'clock' : 'check'} color={warn ? colors.statusWarnOnSurface : colors.statusOkOnSurface} size={15} />
        <AppText variant="small" tone={warn ? 'warn' : 'ok'}>{`${left} left (${percent}% used)`}</AppText>
      </View>
    </View>
  );
}

/** The Budget tab (sample data): what the trip has cost you, the shared trip budget, your private budget and a category budget. */
export function BudgetPreview({ scale }: { scale: number }) {
  const { colors } = useTheme();
  return (
    <PhoneFrame scale={scale} label="Preview of the TripMate Budget screen: the shared trip budget and a private budget, using sample data">
      <TripPageTop active="Budget" />
      <Card tone="strong">
        <AppText variant="heading">What it has cost you</AppText>
        <View style={{ gap: 2 }}>
          <AppText variant="title">₹10,700</AppText>
          <AppText variant="small" tone="secondary">
            Private expenses: ₹600
          </AppText>
          <AppText variant="small" tone="secondary">
            Your share of shared expenses: ₹10,100
          </AppText>
        </View>
      </Card>
      <Card>
        <AppText variant="heading">Trip budget (shared)</AppText>
        <BudgetLine label="Whole trip" spent="₹40,400 of ₹60,000" percent={67} left="₹19,600" />
      </Card>
      <Card>
        <AppText variant="heading">My private budget</AppText>
        <AppText variant="small" tone="secondary">
          Only you can see this.
        </AppText>
        <BudgetLine label="You" spent="₹10,700 of ₹12,000" percent={89} left="₹1,300" warn />
        <View style={{ gap: 4 }}>
          <AppText variant="small" style={{ fontWeight: '600' }}>
            My budget (INR)
          </AppText>
          <View style={{ minHeight: 46, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background, justifyContent: 'center', paddingHorizontal: spacing.md }}>
            <AppText>12,000</AppText>
          </View>
        </View>
        <FakeButton label="Save budget" />
      </Card>
      <Card>
        <AppText variant="heading">Category budgets</AppText>
        <BudgetLine label="Food" spent="₹5,600 of ₹10,000" percent={56} left="₹4,400" />
      </Card>
    </PhoneFrame>
  );
}
