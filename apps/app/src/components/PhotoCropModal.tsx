import { useEffect, useRef, type ComponentRef } from 'react';
import { Animated, Easing, Image, Modal, PanResponder, Platform, Pressable, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COVER_ASPECT, clampCrop, cropRect, displaySize, zoomAround, type CropRect, type CropState, type Point } from '../lib/cropMath';
import { MIN_SCALE, distance, doubleTapScale, isTap, wheelScale } from '../lib/zoomMath';
import { useReducedMotion } from '../theme/motion';
import { radius, spacing } from '../theme/tokens';
import { AppText } from './AppText';
import { Button } from './Button';

export interface PhotoCropModalProps {
  visible: boolean;
  /** The chosen picture (a local address; nothing has been uploaded). */
  uri: string | null;
  width: number;
  height: number;
  /** circle: a square crop shown through a round window (profile photo). wide: a 16:9 crop (trip cover). */
  shape: 'circle' | 'wide';
  title: string;
  busy?: boolean;
  onCancel: () => void;
  onDone: (rect: CropRect) => void;
}

const ZOOM_STEP = 1.25;
const NATIVE = Platform.OS !== 'web';

/**
 * Move, zoom and crop a chosen photo, then press Done. The window shows exactly what will be saved. Nothing is uploaded here.
 *   Phone    drag to move, pinch to zoom about your fingers, double-tap to zoom in or back out. No buttons.
 *   Website  drag to move, mouse wheel, + / − buttons or the keyboard (+ − and arrow keys) to zoom and move.
 *   Screen readers  the window is an adjustable control: swipe up or down to zoom.
 * The picture always covers the window, so the saved image can never contain a blank edge. Cancel (and Back / Escape) leave without saving.
 *
 * The gesture state lives in a ref and is mirrored to Animated values, so a pinch or drag moves the picture without re-rendering React on every
 * touch event (the earlier version re-rendered and re-sized the image per event, which stuttered on a phone).
 */
export function PhotoCropModal({ visible, uri, width, height, shape, title, busy = false, onCancel, onDone }: PhotoCropModalProps) {
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const maxW = Math.min(win.width - spacing.md * 2, shape === 'circle' ? 340 : 560);
  const frame = shape === 'circle' ? { w: maxW, h: maxW } : { w: maxW, h: Math.round(maxW / COVER_ASPECT) };
  const img = { w: Math.max(1, width), h: Math.max(1, height) };

  const st = useRef<CropState>({ zoom: 1, ox: 0, oy: 0 });
  const zoomV = useRef(new Animated.Value(1)).current;
  const oxV = useRef(new Animated.Value(0)).current;
  const oyV = useRef(new Animated.Value(0)).current;
  const latest = useRef({ img, frame, reduced });
  latest.current = { img, frame, reduced };
  const frameRef = useRef<ComponentRef<typeof View>>(null);
  const centre = useRef<Point | null>(null);
  const anim = useRef<Animated.CompositeAnimation | null>(null);
  const g = useRef({ mode: 'none' as 'none' | 'pan' | 'pinch', from: { x: 0, y: 0 } as Point, startDist: 0, base: st.current, t0: 0, moved: 0, lastTap: { t: 0, x: 0, y: 0 } }).current;

  const put = (c: CropState) => {
    st.current = c;
    zoomV.setValue(c.zoom);
    oxV.setValue(c.ox);
    oyV.setValue(c.oy);
  };
  /** Moves to a state, easing there when asked (buttons, double tap, keys) and not in reduced motion. */
  const goTo = (c: CropState, ease: boolean) => {
    anim.current?.stop();
    const { reduced: r } = latest.current;
    st.current = c;
    if (!ease || r) return put(c);
    const t = (v: Animated.Value, to: number) => Animated.timing(v, { toValue: to, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    anim.current = Animated.parallel([t(zoomV, c.zoom), t(oxV, c.ox), t(oyV, c.oy)]);
    anim.current.start();
  };

  useEffect(() => {
    if (visible) {
      anim.current?.stop();
      put({ zoom: 1, ox: 0, oy: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, uri]);

  /** Window position of the frame's centre, so a touch can be expressed relative to it (the focal point of a zoom). */
  const measure = () =>
    frameRef.current?.measureInWindow((x, y, w, h) => {
      centre.current = { x: x + w / 2, y: y + h / 2 };
    });
  const rel = (p: Point): Point => ({ x: p.x - (centre.current?.x ?? p.x), y: p.y - (centre.current?.y ?? p.y) });
  const pts = (e: GestureResponderEvent) => e.nativeEvent.touches.map((t) => ({ x: t.pageX, y: t.pageY }));
  const mid = (p: Point[]): Point => (p.length >= 2 ? { x: (p[0]!.x + p[1]!.x) / 2, y: (p[0]!.y + p[1]!.y) / 2 } : { x: p[0]!.x, y: p[0]!.y });
  /** Starts (or restarts, when a finger lands or lifts) a gesture from the picture's current state, so nothing jumps. */
  const rebase = (p: Point[]) => {
    if (p.length === 0) {
      g.mode = 'none';
      return;
    }
    g.base = st.current;
    g.from = rel(mid(p));
    g.mode = p.length >= 2 ? 'pinch' : 'pan';
    g.startDist = p.length >= 2 ? distance(p[0]!, p[1]!) : 0;
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // a pinch must not be taken over by anything underneath (a scroll view, the dialog): keep the gesture until the fingers lift
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (e) => {
        anim.current?.stop();
        measure();
        g.t0 = Date.now();
        g.moved = 0;
        rebase(pts(e));
      },
      onPanResponderMove: (e) => {
        const p = pts(e);
        if (p.length === 0) return;
        const want = p.length >= 2 ? 'pinch' : 'pan';
        if (g.mode !== want) rebase(p); // a second finger landed, or one lifted: carry on from here
        const { img: i, frame: f } = latest.current;
        const now = rel(mid(p));
        g.moved = Math.max(g.moved, Math.hypot(now.x - g.from.x, now.y - g.from.y));
        const zoom = g.mode === 'pinch' && g.startDist > 0 ? g.base.zoom * (distance(p[0]!, p[1]!) / g.startDist) : g.base.zoom;
        put(zoomAround(g.base, zoom, g.from, now, i, f));
      },
      onPanResponderRelease: (e) => {
        const wasPan = g.mode === 'pan';
        const held = Date.now() - g.t0;
        g.mode = 'none';
        if (!wasPan || !isTap(g.moved, held)) return;
        // a quick tap: two in a row, close together, zoom in about the tap (or back out)
        const at = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
        const now = Date.now();
        const last = g.lastTap;
        if (now - last.t < 320 && Math.hypot(at.x - last.x, at.y - last.y) < 40) {
          g.lastTap = { t: 0, x: 0, y: 0 };
          const { img: i, frame: f } = latest.current;
          const target = doubleTapScale(st.current.zoom);
          const p = rel(at);
          goTo(zoomAround(st.current, target, p, target === MIN_SCALE ? { x: 0, y: 0 } : p, i, f), true);
        } else {
          g.lastTap = { t: now, x: at.x, y: at.y };
        }
      },
      onPanResponderTerminate: () => {
        g.mode = 'none';
      },
    }),
  ).current;

  const zoomBy = (factor: number) => {
    const { img: i, frame: f } = latest.current;
    goTo(zoomAround(st.current, st.current.zoom * factor, { x: 0, y: 0 }, { x: 0, y: 0 }, i, f), true);
  };
  const nudge = (dx: number, dy: number) => {
    const { img: i, frame: f } = latest.current;
    goTo(clampCrop({ ...st.current, ox: st.current.ox + dx, oy: st.current.oy + dy }, i, f), false);
  };
  const onWheel = (e: { deltaY: number; preventDefault?: () => void }) => {
    e.preventDefault?.();
    const { img: i, frame: f } = latest.current;
    goTo(zoomAround(st.current, wheelScale(st.current.zoom, e.deltaY), { x: 0, y: 0 }, { x: 0, y: 0 }, i, f), false);
  };
  const onKeyDown = (e: { key: string; preventDefault?: () => void }) => {
    const k = e.key;
    if (k === '+' || k === '=') zoomBy(ZOOM_STEP);
    else if (k === '-' || k === '_') zoomBy(1 / ZOOM_STEP);
    else if (k === 'ArrowLeft') nudge(24, 0);
    else if (k === 'ArrowRight') nudge(-24, 0);
    else if (k === 'ArrowUp') nudge(0, 24);
    else if (k === 'ArrowDown') nudge(0, -24);
    else return;
    e.preventDefault?.();
  };
  const webOnly = Platform.OS === 'web' ? ({ onWheel, onKeyDown, tabIndex: 0 } as object) : {};

  const base = displaySize(img, frame, 1); // laid out once at the "covers the window" size; zoom and move are transforms
  const dim = 'rgba(8,12,10,0.62)';
  const ring = shape === 'circle' ? 400 : 0;

  const zoomButton = (label: string, glyph: string, factor: number, testID: string) => (
    <Pressable
      testID={testID}
      role="button"
      aria-label={label}
      onPress={() => zoomBy(factor)}
      hitSlop={6}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.18)' })}
    >
      <AppText variant="title" style={{ color: '#FFFFFF', lineHeight: 28 }}>{glyph}</AppText>
    </Pressable>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View testID="photo-crop" role="dialog" aria-modal aria-label={title} style={{ flex: 1, backgroundColor: 'rgba(8,12,10,0.97)', paddingTop: Math.max(insets.top, 12) + spacing.md, paddingBottom: Math.max(insets.bottom, 12) + spacing.md, paddingHorizontal: spacing.md, alignItems: 'center', justifyContent: 'center', gap: spacing.md }}>
        <AppText variant="title" style={{ color: '#FFFFFF' }}>{title}</AppText>
        <View
          ref={frameRef}
          testID="photo-crop-frame"
          onLayout={measure}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Photo position and zoom"
          accessibilityHint="Swipe up to zoom in and down to zoom out"
          accessibilityActions={[{ name: 'increment', label: 'Zoom in' }, { name: 'decrement', label: 'Zoom out' }]}
          onAccessibilityAction={(e) => zoomBy(e.nativeEvent.actionName === 'increment' ? ZOOM_STEP : 1 / ZOOM_STEP)}
          style={{ width: frame.w, height: frame.h, overflow: 'hidden', borderRadius: shape === 'wide' ? radius.lg : 0, backgroundColor: '#000' }}
          {...pan.panHandlers}
          {...webOnly}
        >
          {uri && (
            <Animated.Image
              source={{ uri }}
              alt="The photo you are adjusting"
              accessibilityLabel="The photo you are adjusting"
              resizeMode="stretch"
              resizeMethod="scale"
              style={{ position: 'absolute', width: base.w, height: base.h, left: (frame.w - base.w) / 2, top: (frame.h - base.h) / 2, transform: [{ translateX: oxV }, { translateY: oyV }, { scale: zoomV }] }}
            />
          )}
          {shape === 'circle' && (
            // a thick dark ring around a round hole: what is outside the circle is dimmed
            <View pointerEvents="none" style={{ position: 'absolute', left: -ring, top: -ring, width: frame.w + ring * 2, height: frame.h + ring * 2, borderRadius: frame.w / 2 + ring, borderWidth: ring, borderColor: dim }} />
          )}
        </View>
        <AppText variant="small" style={{ color: 'rgba(255,255,255,0.78)', textAlign: 'center' }} testID="photo-crop-hint">
          {NATIVE ? 'Drag to move. Pinch or double-tap to zoom.' : 'Drag to move. Scroll, use + and − (or the keyboard) to zoom.'}
        </AppText>
        {!NATIVE && (
          <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'center' }}>
            {zoomButton('Zoom out', '−', 1 / ZOOM_STEP, 'photo-crop-zoom-out')}
            {zoomButton('Zoom in', '+', ZOOM_STEP, 'photo-crop-zoom-in')}
          </View>
        )}
        <View style={{ flexDirection: 'row', gap: spacing.sm, alignSelf: 'stretch', justifyContent: 'center' }}>
          <View style={{ minWidth: 120 }}>
            <Button testID="photo-crop-cancel" label="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
          </View>
          <View style={{ minWidth: 120 }}>
            <Button testID="photo-crop-done" label="Done" loading={busy} onPress={() => onDone(cropRect(st.current, img, frame))} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
