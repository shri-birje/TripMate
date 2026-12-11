import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Platform, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { hapticSelect } from './haptics';
import { ElasticMachine, REFRESH_HOLD, settleWithin } from './elastic';

/**
 * iOS-style rubber-banding and pull-to-refresh for a scrolling page, drawn by us so it is identical on every Android phone (see elastic.ts for the rules).
 *
 *  - Pulling down at the top, or pushing up at the bottom, moves the WHOLE page beyond its end, following the finger with growing resistance, and springs
 *    back on release. A quick flick that reaches an end gives a small bounce. Only the page content moves; the navigation bar stays where it is.
 *  - A pull down from the top that passes the threshold starts a refresh when released: the page rests a little lower with a visible spinner until the real
 *    refresh ends (no timer; a refresh that hangs is released after `maxMs`). Releasing earlier just springs back. The bottom never refreshes.
 *  - The gesture is taken over only when a mostly-vertical drag pushes out past an end, so normal scrolling, taps, sideways swipes and long-presses are
 *    untouched. The offset is read from scroll events into refs, the stretch is a transform on the native thread: no React render per frame.
 *  - Reduced motion: the page does not move; the spinner alone shows the pull and the refresh.
 * Android only. iOS keeps its own bounce (and the platform RefreshControl); the website uses the browser's.
 */
export function useElastic(opts: { enabled: boolean; reduced: boolean; refresh: (() => Promise<unknown>) | null; maxMs?: number }) {
  const machine = useRef(new ElasticMachine()).current;
  const pull = useRef(new Animated.Value(0)).current;
  const armed = useRef(new Animated.Value(0)).current;
  const spin = useRef(new Animated.Value(0)).current;
  const [refreshing, setRefreshing] = useState(false);
  const contentH = useRef(0);
  const viewH = useRef(0);
  const live = useRef(opts);
  live.current = opts;
  const loop = useRef<Animated.CompositeAnimation | null>(null);

  const spring = useCallback(
    (to: number, velocity = 0) => {
      if (live.current.reduced) {
        pull.setValue(to);
        return;
      }
      Animated.spring(pull, { toValue: to, velocity, useNativeDriver: true, stiffness: 240, damping: 24, mass: 0.9 }).start();
    },
    [pull],
  );
  const setArmed = useCallback(
    (on: boolean) => {
      Animated.timing(armed, { toValue: on ? 1 : 0, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    },
    [armed],
  );

  const run = useCallback(async () => {
    const refresh = live.current.refresh;
    if (!refresh || machine.running) return;
    machine.running = true;
    setRefreshing(true);
    spring(REFRESH_HOLD);
    spin.setValue(0);
    loop.current = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 800, easing: Easing.linear, useNativeDriver: true }));
    loop.current.start();
    try {
      await settleWithin(refresh(), live.current.maxMs ?? 25_000);
    } finally {
      loop.current?.stop();
      machine.running = false;
      setRefreshing(false);
      armed.setValue(0);
      spring(0);
    }
  }, [armed, machine, spin, spring]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_e, s) => (live.current.enabled && machine.capture(s.dx, s.dy) !== null),
        onPanResponderGrant: () => pull.stopAnimation(),
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderMove: (_e, s) => {
          const m = machine.move(s.dy);
          pull.setValue(m.stretch);
          if (m.crossed) {
            setArmed(m.armed);
            if (m.armed) hapticSelect();
          }
        },
        onPanResponderRelease: (_e, s) => {
          const r = machine.release();
          if (r.action === 'refresh' && live.current.refresh) void run();
          else {
            setArmed(false);
            spring(0, s.vy * 0.2);
          }
        },
        onPanResponderTerminate: () => {
          machine.cancel();
          setArmed(false);
          if (!machine.running) spring(0);
        },
      }),
    [machine, pull, run, setArmed, spring],
  );

  useEffect(
    () => () => {
      pull.stopAnimation();
      loop.current?.stop();
    },
    [pull],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const maxY = Math.max(0, contentH.current - viewH.current);
      const hit = machine.scroll(e.nativeEvent.contentOffset.y, Date.now(), maxY);
      if (hit && !live.current.reduced && !machine.running) {
        // a flick reached an end: a small, quick bounce out and back
        pull.stopAnimation();
        Animated.sequence([
          Animated.spring(pull, { toValue: hit.bounce, useNativeDriver: true, stiffness: 520, damping: 26, mass: 0.8 }),
          Animated.spring(pull, { toValue: 0, useNativeDriver: true, stiffness: 260, damping: 22, mass: 0.9 }),
        ]).start();
      }
    },
    [machine, pull],
  );
  const onContentSizeChange = useCallback((_w: number, h: number) => {
    contentH.current = h;
  }, []);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    viewH.current = e.nativeEvent.layout.height;
  }, []);
  const onTouchStart = useCallback(() => {
    machine.touchStart();
    if (!machine.running) pull.stopAnimation(); // a new touch takes hold of a bounce that is still settling
  }, [machine, pull]);
  const onTouchEnd = useCallback(() => machine.touchEnd(), [machine]);

  const attach = opts.enabled && Platform.OS === 'android';
  return {
    attach,
    pull,
    armed,
    spin,
    refreshing,
    panHandlers: attach ? { ...responder.panHandlers, onTouchStart, onTouchEnd, onTouchCancel: onTouchEnd } : {},
    scrollProps: attach ? { onScroll, onContentSizeChange, scrollEventThrottle: 16, overScrollMode: 'never' as const } : {},
    onLayout,
  };
}

/**
 * Pull-to-refresh state for platforms that use the system's own control (iOS): `refreshing` is true exactly while the real refresh runs, a second pull
 * while one runs is ignored, and a refresh that hangs is released after `maxMs`.
 */
export function usePullRefresh(refresh: () => Promise<unknown>, maxMs = 25_000) {
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);
  const latest = useRef(refresh);
  latest.current = refresh;
  const onRefresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    void settleWithin(latest.current(), maxMs).finally(() => {
      running.current = false;
      setRefreshing(false);
    });
  }, [maxMs]);
  return { refreshing, onRefresh };
}
