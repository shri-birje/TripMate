import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Banner } from './Banner';
import { Button } from './Button';
import { Card } from './Card';
import { radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { SkeletonBlock, SkeletonCard, SkeletonGroup, SkeletonText } from './Skeleton';

/**
 * Ready-made skeletons for the screens that load data. Each keeps the test id of the loading line it replaces (`testID`), so tests and
 * screen readers find the same element.
 *
 * LOAD-STATE CONVENTION (follow it on every screen that fetches, including the Plan screens Itinerary, Packing, Tasks and Polls):
 *   1. `query.isPending` (no data yet) renders the matching skeleton. Never test `isFetching`/`isLoading` for it: a background refetch must keep the
 *      data on screen. Never a bare spinner or "Loading…" text.
 *   2. `query.error && !query.data` renders a Banner (kind error) with a "Try again" Button that calls refetch(): no endless loading.
 *   3. Loaded and empty is its own state (an empty-state Card), never the skeleton.
 *   4. A failed background refetch with data on screen keeps the data.
 * `LoadState` below wraps rules 1 to 3. They mirror the real layout (same thumbnail size, same card padding) so nothing jumps when the data arrives.
 */

/** A trip card: thumbnail, status chip, name, place, dates. Same size as TripCard. */
function TripCardShape() {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: spacing.md - 2, padding: spacing.sm + 2, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border }}>
      <SkeletonBlock width={92} height={106} round={radius.md} />
      <View style={{ flex: 1, gap: 9, justifyContent: 'center' }}>
        <SkeletonBlock width={72} height={20} round={10} />
        <SkeletonBlock width="85%" height={16} />
        <SkeletonBlock width="55%" height={12} />
        <SkeletonBlock width="70%" height={12} />
      </View>
    </View>
  );
}

export function TripListSkeleton({ testID, count = 3, label = 'Loading your trips' }: { testID?: string; count?: number; label?: string }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.sm + 2 }}>
      {Array.from({ length: count }, (_, i) => (
        <TripCardShape key={i} />
      ))}
    </SkeletonGroup>
  );
}

/** Rows with a round avatar or icon, a line of text and a short figure (expenses, payments, balances, people). */
export function RowsSkeleton({ testID, rows = 4, label }: { testID?: string; rows?: number; label: string }) {
  return (
    <SkeletonGroup testID={testID} label={label}>
      <SkeletonCard style={{ gap: spacing.md }}>
        {Array.from({ length: rows }, (_, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 }}>
            <SkeletonBlock width={40} height={40} round={20} />
            <View style={{ flex: 1, gap: 8 }}>
              <SkeletonBlock width={i % 2 ? '55%' : '70%'} height={14} />
              <SkeletonBlock width="38%" height={11} />
            </View>
            <SkeletonBlock width={52} height={14} />
          </View>
        ))}
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** A trip's top: a wide cover area, a title and a few lines. */
export function TripHeaderSkeleton({ testID, label = 'Loading the trip' }: { testID?: string; label?: string }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      <SkeletonBlock height={170} round={radius.lg} />
      <SkeletonBlock width="65%" height={24} />
      <SkeletonBlock width="40%" height={13} />
      <SkeletonCard>
        <SkeletonText lines={3} />
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** The profile: avatar, name, e-mail and a form card. */
export function ProfileSkeleton({ testID, label = 'Loading your profile' }: { testID?: string; label?: string }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md, alignItems: 'center' }}>
      <SkeletonBlock width={96} height={96} round={48} />
      <SkeletonBlock width={140} height={18} />
      <SkeletonBlock width={180} height={12} />
      <View style={{ alignSelf: 'stretch' }}>
        <SkeletonCard style={{ gap: spacing.md }}>
          <SkeletonBlock width="30%" height={12} />
          <SkeletonBlock height={46} round={radius.md} />
          <SkeletonBlock width="30%" height={12} />
          <SkeletonBlock height={46} round={radius.md} />
        </SkeletonCard>
      </View>
    </SkeletonGroup>
  );
}

/** Insights: summary tiles, a ring and category rows. */
export function InsightsSkeleton({ testID, label = 'Loading your spending' }: { testID?: string; label?: string }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      <SkeletonBlock height={44} round={radius.md} />
      <SkeletonCard>
        <View style={{ flexDirection: 'row', gap: spacing.lg }}>
          <View style={{ flex: 1, gap: 8 }}>
            <SkeletonBlock width="50%" height={11} />
            <SkeletonBlock width="70%" height={22} />
          </View>
          <View style={{ flex: 1, gap: 8 }}>
            <SkeletonBlock width="50%" height={11} />
            <SkeletonBlock width="40%" height={22} />
          </View>
        </View>
      </SkeletonCard>
      <SkeletonCard style={{ alignItems: 'center', gap: spacing.md }}>
        <SkeletonBlock width={200} height={200} round={100} />
        <View style={{ alignSelf: 'stretch', gap: 10 }}>
          <SkeletonBlock height={14} />
          <SkeletonBlock height={14} width="85%" />
          <SkeletonBlock height={14} width="70%" />
        </View>
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** A single card with a few lines (summary cards, budget, simple panels). */
export function CardSkeleton({ testID, label, lines = 3 }: { testID?: string; label: string; lines?: number }) {
  return (
    <SkeletonGroup testID={testID} label={label}>
      <SkeletonCard>
        <SkeletonBlock width="45%" height={16} />
        <SkeletonText lines={lines} />
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** The Plan hub: a few section cards (itinerary, packing, tasks, polls), each with a title, a count and a line or two. */
export function PlanHubSkeleton({ testID, label = 'Loading the plan' }: { testID?: string; label?: string }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      {Array.from({ length: 4 }, (_, i) => (
        <SkeletonCard key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          <SkeletonBlock width={44} height={44} round={radius.md} />
          <View style={{ flex: 1, gap: 8 }}>
            <SkeletonBlock width="45%" height={15} />
            <SkeletonBlock width="70%" height={11} />
          </View>
          <SkeletonBlock width={28} height={14} />
        </SkeletonCard>
      ))}
    </SkeletonGroup>
  );
}

/** Itinerary: day headings, each with a few timed items. */
export function ItinerarySkeleton({ testID, label = 'Loading the itinerary', days = 2 }: { testID?: string; label?: string; days?: number }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      {Array.from({ length: days }, (_, d) => (
        <View key={d} style={{ gap: spacing.sm }}>
          <SkeletonBlock width={140} height={16} />
          <SkeletonCard style={{ gap: spacing.md }}>
            {Array.from({ length: 3 }, (_, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: spacing.sm + 2 }}>
                <SkeletonBlock width={48} height={14} />
                <View style={{ flex: 1, gap: 8 }}>
                  <SkeletonBlock width={i % 2 ? '60%' : '75%'} height={14} />
                  <SkeletonBlock width="40%" height={11} />
                </View>
              </View>
            ))}
          </SkeletonCard>
        </View>
      ))}
    </SkeletonGroup>
  );
}

/** Packing: category headings with check rows (a square box and a line). */
export function PackingSkeleton({ testID, label = 'Loading the packing list', groups = 2 }: { testID?: string; label?: string; groups?: number }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      {Array.from({ length: groups }, (_, g) => (
        <SkeletonCard key={g} style={{ gap: spacing.md }}>
          <SkeletonBlock width={110} height={14} />
          {Array.from({ length: 3 }, (_, i) => (
            <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 }}>
              <SkeletonBlock width={24} height={24} round={6} />
              <SkeletonBlock width={i % 2 ? '50%' : '65%'} height={13} />
            </View>
          ))}
        </SkeletonCard>
      ))}
    </SkeletonGroup>
  );
}

/** Tasks: rows with a check circle, a title, a small due line and an assignee dot. */
export function TaskListSkeleton({ testID, label = 'Loading the tasks', rows = 4 }: { testID?: string; label?: string; rows?: number }) {
  return (
    <SkeletonGroup testID={testID} label={label}>
      <SkeletonCard style={{ gap: spacing.md }}>
        {Array.from({ length: rows }, (_, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 }}>
            <SkeletonBlock width={24} height={24} round={12} />
            <View style={{ flex: 1, gap: 8 }}>
              <SkeletonBlock width={i % 2 ? '55%' : '72%'} height={14} />
              <SkeletonBlock width="30%" height={11} />
            </View>
            <SkeletonBlock width={28} height={28} round={14} />
          </View>
        ))}
      </SkeletonCard>
    </SkeletonGroup>
  );
}

/** Polls: a question and a few option bars. */
export function PollSkeleton({ testID, label = 'Loading the polls', polls = 2 }: { testID?: string; label?: string; polls?: number }) {
  return (
    <SkeletonGroup testID={testID} label={label} style={{ gap: spacing.md }}>
      {Array.from({ length: polls }, (_, p) => (
        <SkeletonCard key={p} style={{ gap: spacing.sm + 2 }}>
          <SkeletonBlock width="80%" height={16} />
          <SkeletonBlock height={40} round={radius.md} />
          <SkeletonBlock height={40} round={radius.md} />
          <SkeletonBlock width="35%" height={11} />
        </SkeletonCard>
      ))}
    </SkeletonGroup>
  );
}

/**
 * The load-state convention in one wrapper. Pass the react-query result fields:
 *   <LoadState pending={q.isPending} error={q.error && !q.data ? q.error.message : null} onRetry={() => void q.refetch()} retrying={q.isFetching}
 *              skeleton={<TaskListSkeleton testID="tasks-loading" />} empty={q.data?.length === 0 ? <EmptyCard/> : null} testIDPrefix="tasks">
 *     {list}
 *   </LoadState>
 * Skeleton on the first load only, error with Try again, the empty state, else the children.
 */
export function LoadState({ pending, error, onRetry, retrying, skeleton, empty, testIDPrefix, children }: { pending: boolean; error: string | null; onRetry: () => void; retrying?: boolean; skeleton: ReactNode; empty?: ReactNode; testIDPrefix?: string; children: ReactNode }) {
  if (pending) return <>{skeleton}</>;
  if (error) {
    return (
      <Card>
        <Banner kind="error" testID={testIDPrefix ? `${testIDPrefix}-error` : undefined}>
          {error}
        </Banner>
        <Button testID={testIDPrefix ? `${testIDPrefix}-retry` : undefined} label="Try again" variant="secondary" onPress={onRetry} loading={retrying} />
      </Card>
    );
  }
  if (empty) return <>{empty}</>;
  return <>{children}</>;
}
