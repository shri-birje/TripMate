import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Image, Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View, type GestureResponderEvent, type ImageSourcePropType } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { clampPan, distance, doubleTapScale, isTap, pinchScale, wheelScale } from '../lib/zoomMath';
import { Icon } from './Icon';
import { spacing } from '../theme/tokens';

/**
 * A full-screen picture viewer: a dark backdrop, a close button, the picture fitted to the screen, and optional action buttons along the bottom.
 *
 *   Phone    pinch to zoom, drag a zoomed picture, double-tap to zoom in or out.
 *   Website  double-click to zoom in or out, mouse wheel to zoom, drag a zoomed picture.
 *   Both     the close button, Back (Android) and Escape (web) close it.
 *
 * It only shows what it is given; it never loads anything by itself.
 */
export function ImageViewer({ visible, onClose, source, label, footer, placeholder, testID }: { visible: boolean; onClose: () => void; source: ImageSourcePropType | null; label: string; footer?: ReactNode; placeholder?: ReactNode; testID?: string }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  // The gesture's working numbers live in a ref: updating them never re-renders anything.
  const g = useRef({ scale: 1, x: 0, y: 0, mode: 'none' as 'none' | 'pan' | 'pinch', startDist: 0, startScale: 1, startX: 0, startY: 0, originX: 0, originY: 0, startedAt: 0, moved: 0, lastTap: 0 }).current;

  const show = (animate = false) => {
    if (animate) {
      Animated.parallel([
        Animated.spring(scale, { toValue: g.scale, useNativeDriver: false, stiffness: 240, damping: 24 }),
        Animated.spring(tx, { toValue: g.x, useNativeDriver: false, stiffness: 240, damping: 24 }),
        Animated.spring(ty, { toValue: g.y, useNativeDriver: false, stiffness: 240, damping: 24 }),
      ]).start();
    } else {
      scale.setValue(g.scale);
      tx.setValue(g.x);
      ty.setValue(g.y);
    }
  };
  const reset = () => {
    g.scale = 1;
    g.x = 0;
    g.y = 0;
    g.mode = 'none';
    show();
  };
  useEffect(() => {
    if (!visible) reset();
  }, [visible]);

  const points = (e: GestureResponderEvent) => e.nativeEvent.touches.map((t) => ({ x: t.pageX, y: t.pageY }));
  // The viewer fills the screen, so a touch measured from the screen's centre is a touch measured from the picture's centre.
  const rel = (p: { x: number; y: number }) => ({ x: p.x - width / 2, y: p.y - height / 2 });
  const centreOf = (p: { x: number; y: number }[]) => (p.length >= 2 ? { x: (p[0]!.x + p[1]!.x) / 2, y: (p[0]!.y + p[1]!.y) / 2 } : { x: p[0]!.x, y: p[0]!.y });
  /** Starts, or restarts when a finger lands or lifts, a gesture from the current state so nothing jumps. */
  const rebase = (p: { x: number; y: number }[]) => {
    if (p.length === 0) return;
    const c = rel(centreOf(p));
    g.originX = c.x;
    g.originY = c.y;
    g.startX = g.x;
    g.startY = g.y;
    g.startScale = g.scale;
    g.mode = p.length >= 2 ? 'pinch' : 'pan';
    g.startDist = p.length >= 2 ? distance(p[0]!, p[1]!) : 0;
  };
  /** Zoom to `scale` keeping the picture point that was under `from` under `to` (pinch about the fingers, double-tap about the tap). */
  const placeAround = (scaleTo: number, from: { x: number; y: number }, to: { x: number; y: number }) => {
    const k = scaleTo / g.startScale;
    const c = clampPan(to.x - (from.x - g.startX) * k, to.y - (from.y - g.startY) * k, scaleTo, width, height);
    g.scale = scaleTo;
    g.x = scaleTo === 1 ? 0 : c.x;
    g.y = scaleTo === 1 ? 0 : c.y;
  };

  const onGrant = (e: GestureResponderEvent) => {
    g.startedAt = Date.now();
    g.moved = 0;
    rebase(points(e));
  };
  const onMove = (e: GestureResponderEvent) => {
    const p = points(e);
    if (p.length === 0) return;
    if ((p.length >= 2) !== (g.mode === 'pinch')) rebase(p); // a finger landed or lifted: carry on from here
    const now = rel(centreOf(p));
    const dx = now.x - g.originX;
    const dy = now.y - g.originY;
    g.moved = Math.max(g.moved, Math.hypot(dx, dy));
    if (g.mode === 'pinch') {
      g.moved = 99; // a pinch is never a tap
      placeAround(pinchScale(g.startScale, g.startDist, distance(p[0]!, p[1]!)), { x: g.originX, y: g.originY }, now);
      show();
    } else if (g.scale > 1) {
      placeAround(g.scale, { x: g.originX, y: g.originY }, now);
      show();
    }
  };
  const onRelease = (e: GestureResponderEvent) => {
    const now = Date.now();
    if (g.mode === 'pan' && isTap(g.moved, now - g.startedAt)) {
      if (now - g.lastTap < 320) {
        const at = rel({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });
        g.startScale = g.scale;
        g.startX = g.x;
        g.startY = g.y;
        const next = doubleTapScale(g.scale);
        placeAround(next, at, next === 1 ? { x: 0, y: 0 } : at);
        g.lastTap = 0;
        show(true);
      } else {
        g.lastTap = now;
      }
    }
    g.mode = 'none';
  };
  const onWheel = (e: { deltaY: number; preventDefault?: () => void }) => {
    g.scale = wheelScale(g.scale, e.deltaY);
    const c = clampPan(g.x, g.y, g.scale, width, height);
    g.x = g.scale === 1 ? 0 : c.x;
    g.y = g.scale === 1 ? 0 : c.y;
    show();
  };
  const webOnly = Platform.OS === 'web' ? ({ onWheel } as object) : {};

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View testID={testID} role="dialog" aria-modal aria-label={label} style={{ flex: 1, backgroundColor: 'rgba(8,12,10,0.97)' }}>
        <View
          style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={onGrant}
          onResponderMove={onMove}
          onResponderRelease={onRelease}
          onResponderTerminate={onRelease}
          // nothing underneath may take a pinch or drag over once it has started
          onResponderTerminationRequest={() => false}
          {...webOnly}
        >
          {!source && placeholder && <View pointerEvents="none" style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{placeholder}</View>}
          {source && (
            <Animated.View style={{ flex: 1, transform: [{ translateX: tx }, { translateY: ty }, { scale }] }}>
              <Image testID={testID ? `${testID}-image` : undefined} source={source} accessibilityLabel={label} alt={label} resizeMode="contain" style={{ width: '100%', height: '100%' }} />
            </Animated.View>
          )}
        </View>
        <Pressable
          testID="viewer-close"
          role="button"
          aria-label="Close picture"
          onPress={onClose}
          hitSlop={8}
          style={({ pressed }) => ({
            position: 'absolute',
            top: Math.max(insets.top, 12) + 4,
            right: spacing.md,
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: pressed ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.16)',
          })}
        >
          <Icon name="close" color="#FFFFFF" size={24} />
        </Pressable>
        {footer && (
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.md, paddingBottom: Math.max(insets.bottom, 12) + 8, gap: spacing.sm, alignItems: 'center' }}>{footer}</View>
        )}
      </View>
    </Modal>
  );
}
