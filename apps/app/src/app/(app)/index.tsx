import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { LayoutAnimation, Platform, Pressable, View } from 'react-native';
import { groupTripsByPhase, tripsForHomeFilter, type HomeFilter, type Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { FadeSwap, Screen } from '../../components/Screen';
import { StaggerIn } from '../../components/StaggerIn';
import { TripListSkeleton } from '../../components/skeletons';
import { UnderlineTabs } from '../../components/UnderlineTabs';
import { HomeChips } from '../../features/home/HomeChips';
import { HomeHeader } from '../../features/home/HomeHeader';
import { LongPressTripCard } from '../../features/home/LongPressTripCard';
import { DEFAULT_STATUS, buildHomeChips, filterHomeTrips, type StatusFilter } from '../../features/home/homeFilters';
import { HomeSummary } from '../../features/trips/HomeSummary';
import { useCoverCleanupSweep } from '../../features/trips/tripDeletionApi';
import { TripCard } from '../../features/trips/TripCard';
import { useTrips } from '../../features/trips/tripApi';
import { useUserId } from '../../features/auth/AuthProvider';
import { homeRefreshPredicate } from '../../lib/liveSync';
import { useLayoutMode } from '../../lib/useLayoutMode';
import { todayIso } from '../../lib/today';
import { useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

type Phase = HomeFilter;
// All | Completed | Ongoing | Upcoming: All is selected first and lists every trip that is not archived.
const TABS: { value: Phase; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'completed', label: 'Completed' },
  { value: 'ongoing', label: 'Ongoing' },
  { value: 'upcoming', label: 'Upcoming' },
];
const EMPTY: Record<Exclude<Phase, 'all'>, { title: string; hint: string }> = {
  ongoing: { title: 'Nothing under way right now', hint: 'Trips whose dates include today appear here.' },
  upcoming: { title: 'No trips planned yet', hint: 'Trips that start later appear here.' },
  completed: { title: 'No finished trips yet', hint: 'Trips whose end date has passed appear here.' },
};

/**
 * Home: the person's trips by status.
 *
 *   Phone    a compact header (search button, brand, three-dot menu). The search grows into a field, filters the trips live and offers quick
 *            filters taken from the person's real trips (see features/home). Trip cards open a small Edit / Add expense menu on a long press.
 *   Website  the side navigation carries the brand, so the page starts with a visible search bar (a shortcut to the Search screen).
 *
 * The status tabs read All | Completed | Ongoing | Upcoming (All first). Archived trips live on their own screen, so they never appear here.
 */
export default function HomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const mode = useLayoutMode();
  const reduced = useReducedMotion();
  const desktop = mode === 'desktop';
  const qc = useQueryClient();
  const userId = useUserId();
  // Pull to refresh re-reads only what Home shows (trip list and the summary's per-trip figures), all at once; never Insights or other mounted screens.
  const refreshHome = useCallback(() => qc.refetchQueries({ type: 'active', predicate: (q) => homeRefreshPredicate(userId)(q.queryKey) }), [qc, userId]);
  useCoverCleanupSweep(); // retries any cover-photo clean-up left over from a trip deleted earlier (one cheap read, usually empty)
  const { data: trips, isPending, error, refetch, isFetching } = useTrips();
  const [phase, setPhase] = useState<Phase>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>(DEFAULT_STATUS);

  const today = todayIso();
  const groups = useMemo(() => (trips ? groupTripsByPhase(trips, today) : null), [trips, today]);
  const visibleCount = groups ? groups.ongoing.length + groups.upcoming.length + groups.completed.length : 0;
  const shown: Trip[] = groups ? tripsForHomeFilter(groups, phase) : [];
  const countOf = (f: Phase) => (groups ? tripsForHomeFilter(groups, f).length : 0);
  // The trip that is happening now (or, failing that, the next one): the one whose spending is shown first on Home.
  const focusTrip = groups ? (groups.ongoing[0] ?? groups.upcoming[0] ?? null) : null;
  const newTrip = () => router.push('/trips/new');
  const openTrip = (tripId: string) => router.push(`/trips/${tripId}`);

  // Phone search: the typed words and the selected status narrow the trips, live.
  const chips = useMemo(() => buildHomeChips(trips ?? [], today, query), [trips, today, query]);
  const searching = !desktop && searchOpen;
  const results = useMemo(() => (searching && trips ? filterHomeTrips(trips, query, status, today) : []), [searching, trips, query, status, today]);
  const smooth = useCallback(() => {
    // the list below glides to its new height on the phone (best effort; the website and reduced motion skip it)
    if (Platform.OS === 'web' || reduced) return;
    try {
      LayoutAnimation.configureNext(LayoutAnimation.create(180, 'easeInEaseOut', 'opacity'));
    } catch {
      /* not supported here: the list simply updates */
    }
  }, [reduced]);
  const changeQuery = useCallback(
    (q: string) => {
      smooth();
      setQuery(q);
    },
    [smooth],
  );
  const changeChip = useCallback(
    (id: StatusFilter) => {
      smooth();
      setStatus(id);
    },
    [smooth],
  );
  const changeOpen = useCallback(
    (open: boolean) => {
      setSearchOpen(open);
      if (!open) {
        setQuery('');
        setStatus(DEFAULT_STATUS);
      }
    },
    [],
  );

  return (
    <Screen liveMs={90_000} onRefresh={refreshHome}>
      {desktop ? (
        // The website: the brand is in the side navigation, so the page opens with the search bar.
        <View testID="home-header" style={{ marginTop: spacing.sm }}>
          <Pressable
            testID="home-search"
            onPress={() => router.navigate('/search')}
            role="button"
            aria-label="Search your trips"
            style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2, paddingHorizontal: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface }}
          >
            <Icon name="search" color={colors.textSecondaryOnSurface} size={22} />
            <AppText tone="secondary" style={{ color: colors.textSecondaryOnSurface }}>
              Search trips
            </AppText>
          </Pressable>
        </View>
      ) : (
        <HomeHeader expanded={searchOpen} onExpandedChange={changeOpen} query={query} onQueryChange={changeQuery} />
      )}

      {searching && <HomeChips chips={chips} activeId={status} onChange={changeChip} />}

      {isPending && <TripListSkeleton testID="trips-loading" />}

      {error && !trips && (
        <Card>
          <Banner kind="error" testID="trips-error">
            {error.message}
          </Banner>
          <Button testID="trips-retry" label="Try again" variant="secondary" onPress={() => void refetch()} loading={isFetching} />
        </Card>
      )}

      {groups && visibleCount === 0 && (
        <Card>
          <AppText variant="heading" testID="empty-title">
            Your next adventure starts here.
          </AppText>
          <AppText tone="secondary">Create your first trip and invite your friends to start planning together.</AppText>
          <Button testID="create-trip" label="Create a trip" onPress={newTrip} />
        </Card>
      )}

      {/* the phone's open search: the matching trips, live */}
      {searching && groups && visibleCount > 0 && (
        <View testID="search-results" style={{ gap: spacing.sm + 2 }}>
          <AppText variant="small" tone="secondary" testID="search-count" aria-live="polite">
            {results.length === 1 ? '1 trip' : `${results.length} trips`}
            {query.trim() !== '' || status !== DEFAULT_STATUS ? ' match' : ''}
          </AppText>
          {results.length === 0 ? (
            <Card>
              <AppText variant="heading" testID="search-empty">
                No trips match.
              </AppText>
              <AppText tone="secondary">Try a different word, or clear the filter.</AppText>
            </Card>
          ) : (
            results.map((t) => (
              <StaggerIn key={t.id} step={0} distance={6}>
                <LongPressTripCard trip={t} onOpen={() => openTrip(t.id)} />
              </StaggerIn>
            ))
          )}
        </View>
      )}

      {!searching && groups && visibleCount > 0 && (
        <>
          <HomeSummary focus={focusTrip} tripIds={(trips ?? []).filter((t) => t.status !== 'archived').map((t) => t.id)} />
          <UnderlineTabs
            label="Trip status"
            testIDPrefix="status"
            options={TABS.map((t) => ({ ...t, accessibilityLabel: `${t.label}, ${countOf(t.value)}` }))}
            value={phase}
            onChange={setPhase}
          />
          <FadeSwap contentKey={phase}>
            <View testID={`section-${phase}`} style={desktop ? { gap: spacing.sm + 2, flexDirection: 'row', flexWrap: 'wrap' } : { gap: spacing.sm + 2 }}>
              {shown.length === 0 ? (
                <Card>
                  <AppText variant="heading" testID={`empty-${phase}`}>
                    {phase === 'all' ? EMPTY.ongoing.title : EMPTY[phase].title}
                  </AppText>
                  <AppText tone="secondary">{phase === 'all' ? EMPTY.ongoing.hint : EMPTY[phase].hint}</AppText>
                </Card>
              ) : (
                shown.map((t) => (
                  <View key={t.id} style={desktop ? { width: '49%' } : undefined}>
                    {desktop ? <TripCard trip={t} onPress={() => openTrip(t.id)} /> : <LongPressTripCard trip={t} onOpen={() => openTrip(t.id)} />}
                  </View>
                ))
              )}
            </View>
          </FadeSwap>
        </>
      )}
    </Screen>
  );
}
