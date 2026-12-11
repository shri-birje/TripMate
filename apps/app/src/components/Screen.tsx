import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { contentMaxWidth } from '../lib/layout';
import { LIVE_INTERVAL_MS, anyActiveError, isLiveQueryKey, liveScopePredicate, singleFlight } from '../lib/liveSync';
import { isForeground, useForegroundSignal } from '../lib/useForegroundSignal';
import { useElastic, usePullRefresh } from '../lib/useElastic';
import { PullSpinner } from './PullSpinner';
import { useLayoutMode } from '../lib/useLayoutMode';
import { duration, useReducedMotion } from '../theme/motion';
import { spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { useToast } from './Toast';

/**
 * Standard page: respects the phone's notch and keyboard, scrolls when needed, and keeps content to a comfortable
 * width (wider on the desktop web dashboard). Each page eases in with a short fade and slide (200 ms), which is
 * skipped when the person has asked for reduced motion.
 *
 * The navigation bar is a sibling of the page (see (app)/_layout), so content is never drawn underneath it; the
 * bottom safe area is only added here as extra padding for pages that have no bar.
 */
export interface ScreenProps {
  children: ReactNode;
  /** Pull-to-refresh (phones and tablets only). Default: ask the server again for everything this screen is showing. */
  onRefresh?: () => Promise<unknown>;
  /** Re-read this screen's live data while it is open (default true). false for screens that fan out over every trip (Insights). */
  live?: boolean;
  /** How often, in ms, the open screen re-reads its live data (default LIVE_INTERVAL_MS). */
  liveMs?: number;
}

export function Screen({ children, onRefresh, live = true, liveMs = LIVE_INTERVAL_MS }: ScreenProps) {
  const { colors } = useTheme();
  const qc = useQueryClient();
  const toast = useToast();
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = typeof params.tripId === 'string' ? params.tripId : null;
  const inScope = useMemo(() => liveScopePredicate(tripId), [tripId]);
  const refreshAll = useMemo(
    () =>
      singleFlight(async () => {
        if (onRefresh) await onRefresh();
        // a trip screen asks again for that trip only; the other screens for what is open (never for screens left behind on the stack)
        else await qc.refetchQueries({ type: 'active', predicate: (q) => (tripId ? q.queryKey[2] === tripId : true) });
        if (anyActiveError(qc.getQueryCache().findAll({ type: 'active', predicate: (q) => (tripId ? q.queryKey[2] === tripId : true) }))) toast.show("Couldn't refresh. Check your connection and try again.", 'info');
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, onRefresh, tripId],
  );

  // Live data: only while this screen is the focused one and the app is in the foreground. One request round at a time.
  const readLive = useMemo(() => singleFlight(() => qc.refetchQueries({ type: 'active', predicate: (q) => inScope(q.queryKey) })), [qc, inScope]);
  const focused = useRef(false);
  const seenFocus = useRef(false);
  // After a failed round (offline, server trouble) the next timer rounds are skipped for a growing time (up to 5 minutes), so a phone without a
  // connection does not keep retrying every 30 seconds. Returning to the foreground, to the screen, or coming back online always tries at once.
  const failures = useRef(0);
  const notBefore = useRef(0);
  const round = useCallback(
    (force: boolean) => {
      if (!focused.current || !isForeground()) return;
      if (qc.isMutating() > 0) return; // a save is in flight: never let an older read land on top of it
      if (!force && Date.now() < notBefore.current) return;
      void readLive()
        .then(() => {
          const failed = anyActiveError(qc.getQueryCache().findAll({ type: 'active', predicate: (q) => inScope(q.queryKey) }));
          failures.current = failed ? Math.min(failures.current + 1, 4) : 0;
          notBefore.current = failed ? Date.now() + Math.min(liveMs * 2 ** failures.current, 300_000) : 0;
        })
        .catch(() => {});
    },
    [qc, readLive, liveMs],
  );
  const tick = useCallback(() => round(false), [round]);
  const wake = useCallback(() => round(true), [round]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (seenFocus.current) wake(); // coming back to this screen
      seenFocus.current = true;
      const id = live ? setInterval(tick, liveMs) : null;
      return () => {
        focused.current = false;
        if (id) clearInterval(id);
      };
    }, [live, liveMs, tick, wake]),
  );
  useForegroundSignal(wake, live);

  const mode = useLayoutMode();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const elastic = useElastic({ enabled: true, reduced, refresh: refreshAll });
  const pull = usePullRefresh(refreshAll); // iOS: the system's own control
  const t = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      t.setValue(1);
      return;
    }
    Animated.timing(t, { toValue: 1, duration: duration('screen', false), easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [reduced, t]);

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.background }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View onLayout={elastic.onLayout} style={{ flex: 1 }} {...elastic.panHandlers}>
          {elastic.attach && <PullSpinner pull={elastic.pull} armed={elastic.armed} spin={elastic.spin} />}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            // Android: one gesture (lib/useElastic) gives the rubber-band at both ends AND pull-to-refresh at the top, with our own spinner.
            // iOS: the system's bounce and RefreshControl. Website: the browser's own scrolling.
            {...elastic.scrollProps}
            refreshControl={
              Platform.OS !== 'ios' ? undefined : (
                <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} colors={[colors.primaryText]} progressBackgroundColor={colors.surface} tintColor={colors.primaryText} />
              )
            }
            contentContainerStyle={{ alignItems: 'center', padding: width < 700 ? spacing.md : spacing.lg, paddingBottom: spacing.xl * 2 + insets.bottom }}
          >
            <Animated.View
              style={{
                width: '100%',
                maxWidth: contentMaxWidth(mode, width),
                gap: width < 700 ? spacing.sm + 6 : spacing.md,
                opacity: t,
                transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
              }}
            >
              <Animated.View style={elastic.attach && !reduced ? { transform: [{ translateY: elastic.pull }] } : undefined}>{children}</Animated.View>
            </Animated.View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Re-plays the content transition when `contentKey` changes (used by the Home status tabs). */
export function FadeSwap({ contentKey, children }: { contentKey: string; children: ReactNode }) {
  const reduced = useReducedMotion();
  const t = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced) {
      t.setValue(1);
      return;
    }
    t.setValue(0);
    Animated.timing(t, { toValue: 1, duration: duration('tab', false), easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [contentKey, reduced, t]);
  return (
    <Animated.View style={{ opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>
      <View>{children}</View>
    </Animated.View>
  );
}
