import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import {
  dayHeadingLong,
  UNCATEGORIZED_KEY,
  expenseSection,
  formatDateRange,
  paidByLabel,
  type ExpenseCategory,
  type ExpenseDayGroup,
  type personLabels,
  type StoredExpense,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import { SurfaceContext } from '../../components/Surface';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { categoryColor, categoryIconName } from './chartColors';
import { Collapsible } from './Collapsible';

type Labels = ReturnType<typeof personLabels>;

/** One expense as a row inside its day's surface: tinted category icon, title, category and date, who paid, amount on the right. Opens the detail screen. */
export function ExpenseRow({ details, expense: e, categories, labels }: { details: TripDetails; expense: StoredExpense; categories: readonly ExpenseCategory[]; labels: Labels }) {
  const router = useRouter();
  const { colors, scheme } = useTheme();
  const catIndex = e.categoryId === null ? -1 : categories.findIndex((c) => c.id === e.categoryId);
  const cat = catIndex < 0 ? null : categories[catIndex]!;
  const category = cat?.name ?? 'Uncategorized';
  const tint = categoryColor(cat ? cat.id : UNCATEGORIZED_KEY, Math.max(0, catIndex), scheme);
  return (
    <SurfaceContext.Provider value="surface">
      <Pressable
        testID={`expense-row-${e.id}`}
        onPress={() => router.push(`/trips/${details.trip.id}/expenses/${e.id}`)}
        role="link"
        aria-label={`${e.title}, ${formatMoney(e.amountMinor, details.trip.currency)}${e.deleted ? ', deleted' : ''}`}
        style={({ pressed }: { pressed: boolean }) => ({ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm + 4, minHeight: 56, paddingVertical: spacing.sm + 4, paddingHorizontal: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, opacity: e.deleted ? 0.7 : 1, backgroundColor: pressed ? colors.surface2 : 'transparent' })}
      >
        <View testID={`expense-icon-${e.id}`} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: `${tint}26`, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <Icon name={categoryIconName(cat?.icon)} color={tint} size={20} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
            <AppText testID={`expense-title-${e.id}`} style={{ flex: 1, minWidth: 0, fontWeight: '600', textDecorationLine: e.deleted ? 'line-through' : 'none' }}>
              {e.title}
            </AppText>
            <AppText testID={`expense-amount-${e.id}`} style={{ fontWeight: '600', textAlign: 'right', flexShrink: 0, maxWidth: '45%' }}>
              {formatMoney(e.amountMinor, details.trip.currency)}
            </AppText>
          </View>
          <AppText variant="small" tone="secondary" testID={`expense-meta-${e.id}`}>
            {[category, formatDateRange(e.spentOn, e.spentOn)].filter(Boolean).join(' · ')}
          </AppText>
          <AppText variant="small" tone="secondary" testID={`expense-paidby-${e.id}`}>
            {paidByLabel(e, labels)}
            {e.scope === 'personal' ? ' · Only me' : ' · Shared'}
          </AppText>
          {e.scope === 'personal' && (
            <AppText variant="small" tone="brand" style={{ fontWeight: '600' }} testID={`expense-private-${e.id}`}>
              Only you can see this
            </AppText>
          )}
          {e.deleted && (
            <AppText variant="small" tone="error" testID={`expense-deleted-${e.id}`}>
              Deleted
            </AppText>
          )}
        </View>
      </Pressable>
    </SurfaceContext.Provider>
  );
}

/**
 * A trip day as a card that opens and closes. Closed it shows only the day number, the weekday and date, the number of expenses, the day's total
 * and a chevron; open it also lists that day's expenses. The open/closed state belongs to the screen, so several days can be open at once.
 */
export function ExpenseDayCard({
  group,
  details,
  categories,
  labels,
  open,
  onToggle,
}: {
  group: ExpenseDayGroup<StoredExpense>;
  details: TripDetails;
  categories: readonly ExpenseCategory[];
  labels: Labels;
  open: boolean;
  onToggle: () => void;
}) {
  const { colors } = useTheme();
  const g = group;
  // Day 1 is the trip's first day; money spent before the trip starts or after it ends has its own plain heading (ADR-072)
  const section = expenseSection(g.dateIso, details.trip.startDate, details.trip.endDate);
  const title = section === 'before' ? 'Before the trip' : section === 'after' ? 'After the trip' : `Day ${g.dayNumber ?? ''}`.trim();
  const count = `${g.expenses.length} ${g.expenses.length === 1 ? 'expense' : 'expenses'}`;
  const total = formatMoney(g.totalMinor, details.trip.currency);
  return (
    <SurfaceContext.Provider value="surface">
      <View testID={`expense-day-${g.dateIso}`} style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, overflow: 'hidden' }}>
        <Pressable
          testID={`expense-day-toggle-${g.dateIso}`}
          onPress={onToggle}
          role="button"
          aria-expanded={open}
          aria-label={`${title}, ${dayHeadingLong(g.dateIso)}, ${count}, total ${total}. ${open ? 'Collapse' : 'Expand'}`}
          style={{ paddingVertical: spacing.sm + 4, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56 }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <AppText style={{ fontWeight: '600' }} testID={`expense-day-title-${g.dateIso}`}>
              {title}
            </AppText>
            <AppText variant="small" tone="secondary" testID={`expense-day-date-${g.dateIso}`}>
              {dayHeadingLong(g.dateIso)}
            </AppText>
            <AppText variant="small" tone="secondary" testID={`expense-day-count-${g.dateIso}`}>
              {count}
            </AppText>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 2 }}>
            <AppText style={{ fontWeight: '600' }} testID={`expense-day-total-${g.dateIso}`}>
              {total}
            </AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
              <AppText variant="small" tone="brand" style={{ fontWeight: '600' }} testID={`expense-day-hint-${g.dateIso}`}>
                {open ? 'Collapse' : 'Expand'}
              </AppText>
              <View testID={`expense-day-chevron-${g.dateIso}`} style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
                <Icon name="chevron" color={colors.primaryText} size={22} />
              </View>
            </View>
          </View>
        </Pressable>
        <Collapsible open={open} testID={`expense-day-body-${g.dateIso}`}>
          <View>
            {g.expenses.map((e) => (
              <ExpenseRow key={e.id} details={details} expense={e} categories={categories} labels={labels} />
            ))}
          </View>
        </Collapsible>
      </View>
    </SurfaceContext.Provider>
  );
}
