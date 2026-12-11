import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Platform, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { DEFAULT_REFRESH_ZONE, REFRESH_HOLD, REFRESH_PULL, edgeOfDrag, mayRefresh, rubber, type Edge } from './elastic';

/**
 * Elastic edges and pull-to-refresh for a page, drawn by us so they look and behave the same on every Android phone (the system's own edge effect
 * is a faint glow or stretch on some versions and absent on others) and so a refresh can be limited to a pull that starts in the page's upper part.
 *
 *  - Pulling down at the top, or pushing up at the bottom, stretches the page like a rubber band and springs back on release. It never loads anything.
 *  - A pull that BEGAN at the top inside the refresh zone and passes the threshold starts a refresh when released; the page rests a little lower with a
 *    spinner until the request finishes (no fixed timer: the spinner ends when the refresh does).
 *  - Normal scrolling is untouched: the gesture is taken over only when a mostly-vertical drag runs into an edge. A press-and-hold that does not move is
 *    left to the long-press menu. The page offset is read from scroll events into a ref, so no React render happens per frame; the stretch is a
 *    transform on the native thread.
 *  - Reduced motion: no stretch; the refresh still works and shows only the spinner.
 * Native only: on the website the browser scrolls and nothing here is attached.
 */
export function useElastic(opts: { enabled: boolean; reduced: boolean; refresh: (() => Promise<unknown>) | null; zoneRef?: { current: number } }) {
  const pullY = useRef(new Animated.Value(0)).current;
  const [refreshing, setRefreshing] = useState(false);
  const offsetY = useRef(0);
  const contentH = useRef(0);
  const viewH = useRef(0);
  const viewTop = useRef(0);
  const host = useRef<{ measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null>(null);
  const live = useRef(opts);
  live.current = opts;
  const g = useRef({ edge: null as Edge | null, base: 0, offsetAtStart: 0, startedAtTop: false, startY: 0, refreshAllowed: false, running: false }).current;

  const settle = useCallback(
    (to: number) => {
      if (live.current.reduced) {
        pullY.setValue(0);
        return;
      }
      Animated.spring(pullY, { toValue: to, useNativeDriver: true, stiffness: 220, damping: 22, mass: 0.9 }).start();
    },
    [pullY],
  );

  const run = useCallback(async () => {
    const refresh = live.current.refresh;
    if (!refresh || g.running) return;
    g.running = true;
    setRefreshing(true);
    if (!live.current.reduced) settle(REFRESH_HOLD);
    try {
      await refresh();
    } catch {
      /* the caller tells the person; the spinner just ends */
    } finally {
      g.running = false;
      setRefreshing(false);
      settle(0);
    }
  }, [g, settle]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: () => {
          g.offsetAtStart = offsetY.current; // where the page was when this finger landed
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_e, s) => {
          if (!live.current.enabled || g.running) return false;
          const maxOffsetY = Math.max(0, contentH.current - viewH.current);
          const edge = edgeOfDrag({ dx: s.dx, dy: s.dy, offsetY: offsetY.current, maxOffsetY });
          if (!edge) return false;
          g.edge = edge;
          g.base = s.dy; // the drag counts from where the edge was reached, not from where the finger landed
          g.startedAtTop = edge === 'top' && g.offsetAtStart <= 0.5; // the page was already at the top when the finger landed (not scrolled up to it)
          g.startY = s.y0 - viewTop.current;
          g.refreshAllowed = mayRefresh({ startedAtTop: g.startedAtTop, startY: g.startY, zone: live.current.zoneRef?.current ?? DEFAULT_REFRESH_ZONE, hasRefresh: live.current.refresh !== null });
          return true;
        },
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderMove: (_e, s) => {
          const d = g.edge === 'top' ? s.dy - g.base : g.base - s.dy; // positive = further past the edge
          if (live.current.reduced) return;
          const r = rubber(Math.max(0, d));
          pullY.setValue(g.edge === 'top' ? r : -r);
        },
        onPanResponderRelease: (_e, s) => {
          const d = g.edge === 'top' ? s.dy - g.base : g.base - s.dy;
          const edge = g.edge;
          g.edge = null;
          if (edge === 'top' && g.refreshAllowed && d >= REFRESH_PULL) void run();
          else settle(0);
        },
        onPanResponderTerminate: () => {
          g.edge = null;
          if (!g.running) settle(0);
        },
      }),
    [g, pullY, run, settle],
  );

  useEffect(() => () => pullY.stopAnimation(), [pullY]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetY.current = e.nativeEvent.contentOffset.y;
  }, []);
  const onContentSizeChange = useCallback((_w: number, h: number) => {
    contentH.current = h;
  }, []);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    viewH.current = e.nativeEvent.layout.height;
    host.current?.measureInWindow((_x, y) => {
      viewTop.current = y;
    });
  }, []);

  const attach = opts.enabled && Platform.OS !== 'web';
  return {
    attach,
    host,
    pullY,
    refreshing,
    panHandlers: attach ? responder.panHandlers : {},
    scrollProps: attach ? { onScroll, onContentSizeChange, scrollEventThrottle: 16, bounces: false, overScrollMode: 'never' as const } : {},
    onLayout,
    /** The spinner's opacity: it fades in as the page is pulled down (it is shown at once while refreshing). */
    indicatorOpacity: pullY.interpolate({ inputRange: [0, 24, REFRESH_HOLD], outputRange: [0, 0.35, 1], extrapolate: 'clamp' }),
    easing: Easing.out(Easing.cubic),
  };
}
