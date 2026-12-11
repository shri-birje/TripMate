import { useRouter } from 'expo-router';
import { Pressable, View, useWindowDimensions } from 'react-native';
import { formatMoney } from '../../../lib/format';
import { progressText, type TripDetails, type TripPlanSummary } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Card } from '../../../components/Card';
import { Icon, type IconName } from '../../../components/Icon';
import { LoadState, PlanHubSkeleton } from '../../../components/skeletons';
import { useTheme } from '../../../theme/ThemeProvider';
import { radius, spacing } from '../../../theme/tokens';
import { ArchivedNote } from '../shared/PlanParts';
import { usePlanSummary } from './planSummaryApi';

interface CardDef { key: 'itinerary' | 'packing' | 'tasks' | 'polls'; title: string; icon: IconName; lines: (s: TripPlanSummary, currency: string) => string[] }

/** The summary lines of each card (exported for tests). */
export const PLAN_CARDS: CardDef[] = [
  { key: 'itinerary', title: 'Itinerary', icon: 'route', lines: (s, c) => [
    s.activities.total === 0 ? 'No activities yet' : `${s.activities.completed} of ${s.activities.total} activities done`,
    `Estimated (planning only): ${formatMoney(s.activities.estimated_total_minor, c)}`] },
  { key: 'packing', title: 'Packing list', icon: 'backpack', lines: (s) => [
    `Mine: ${progressText(s.personal_packing.packed, s.personal_packing.total)} packed`,
    `Shared: ${progressText(s.shared_packing.packed, s.shared_packing.total)} packed`] },
  { key: 'tasks', title: 'Travel tasks', icon: 'check', lines: (s) => [
    s.tasks.open + s.tasks.completed === 0 ? 'No tasks yet' : `${s.tasks.open} open${s.tasks.overdue > 0 ? `, ${s.tasks.overdue} overdue` : ''}`,
    `${s.tasks.assigned_to_me} assigned to me`] },
  { key: 'polls', title: 'Group polls', icon: 'insights', lines: (s) => [
    s.polls.open + s.polls.closed === 0 ? 'No polls yet' : `${s.polls.open} open, ${s.polls.closed} closed`,
    `${s.polls.awaiting_my_vote} awaiting my vote`] },
];

/** The Plan hub: four cards (2x2 on wide screens, stacked on phones), each with its summary line. */
export function PlanHub({ details }: { details: TripDetails }) {
  const { trip } = details;
  const q = usePlanSummary(trip.id);
  const router = useRouter();
  const { colors } = useTheme();
  const wide = useWindowDimensions().width >= 760;
  return (
    <>
      {trip.status === 'archived' && <ArchivedNote />}
      <LoadState pending={q.isPending} error={q.error && !q.data ? q.error.message : null} onRetry={() => void q.refetch()} retrying={q.isFetching}
        skeleton={<PlanHubSkeleton testID="plan-loading" />} testIDPrefix="plan">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm + 4 }} testID="plan-cards">
          {PLAN_CARDS.map((c) => (
            <View key={c.key} style={{ width: wide ? '48.8%' : '100%', flexGrow: 1, minWidth: 0 }}>
              <Pressable testID={`plan-card-${c.key}`} role="link" aria-label={`${c.title}. ${q.data ? c.lines(q.data, trip.currency).join('. ') : ''}`} onPress={() => router.push(`/trips/${trip.id}/plan/${c.key}` as never)}>
                <Card>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 }}>
                    <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center' }}>
                      <Icon name={c.icon} color={colors.primaryText} size={22} />
                    </View>
                    <AppText variant="heading" style={{ flex: 1 }}>{c.title}</AppText>
                    <Icon name="arrowRight" color={colors.textSecondary} size={20} />
                  </View>
                  <View style={{ gap: 2 }}>
                    {q.data && c.lines(q.data, trip.currency).map((l, i) => (
                      <AppText key={i} tone={i === 0 ? 'primary' : 'secondary'} variant={i === 0 ? 'body' : 'small'} testID={`plan-summary-${c.key}-${i}`}>{l}</AppText>
                    ))}
                  </View>
                </Card>
              </Pressable>
            </View>
          ))}
        </View>
      </LoadState>
    </>
  );
}
