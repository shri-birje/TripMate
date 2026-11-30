import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, PixelRatio, Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { duration, useReducedMotion } from '../theme/motion';
import { useTheme } from '../theme/ThemeProvider';
import { radius } from '../theme/tokens';

interface Option<T extends string> {
  value: T;
  label: string;
  /** An exact count shown after the label (hidden when missing). */
  count?: number;
}

interface Props<T extends string> {
  /** Spoken by screen readers, e.g. "Payment status". */
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  testIDPrefix: string;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A tonal track with a pill that SLIDES under the chosen option (about 240 ms, instant with reduced motion). The pill's place comes from
 * where each option really is on screen, so nothing depends on a fixed button width. When the options cannot fit on one line (a narrow
 * window or large text) they wrap two by two and the pill still finds its option; every option stays reachable.
 * It only picks what to DISPLAY: choosing an option never changes anything stored.
 */
export function SlidingSegments<T extends string>({ label, options, value, onChange, testIDPrefix }: Props<T>) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const h = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const target = boxes[value];
  const scale = Math.max(1, PixelRatio.getFontScale());
  const need = Math.ceil(Math.max(...options.map((o) => o.label.length + (o.count !== undefined ? 3 : 0))) * 14 * 0.56 * scale) + 20;

  useEffect(() => {
    if (!target) return;
    if (!placed.current || reduced) {
      x.setValue(target.x);
      y.setValue(target.y);
      w.setValue(target.width);
      h.setValue(target.height);
      placed.current = true;
      return;
    }
    const config = { duration: duration('split', reduced) + 60, easing: Easing.out(Easing.cubic), useNativeDriver: false };
    const anim = Animated.parallel([
      Animated.timing(x, { toValue: target.x, ...config }),
      Animated.timing(y, { toValue: target.y, ...config }),
      Animated.timing(w, { toValue: target.width, ...config }),
      Animated.timing(h, { toValue: target.height, ...config }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [target?.x, target?.y, target?.width, target?.height, reduced, x, y, w, h]); // eslint-disable-line react-hooks/exhaustive-deps

  const onLayout = (v: string) => (e: LayoutChangeEvent) => {
    const { x: ox, y: oy, width, height } = e.nativeEvent.layout;
    setBoxes((prev) => {
      const old = prev[v];
      return old && old.x === ox && old.y === oy && old.width === width && old.height === height ? prev : { ...prev, [v]: { x: ox, y: oy, width, height } };
    });
  };

  return (
    <View
      role="radiogroup"
      aria-label={label}
      testID={`${testIDPrefix}-group`}
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'stretch', padding: 4, gap: 2, borderRadius: radius.md + 4, backgroundColor: colors.surface2 }}
    >
      {target && <Animated.View pointerEvents="none" style={{ position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: radius.md, backgroundColor: colors.primary }} />}
      {options.map((o) => {
        const selected = o.value === value;
        const color = selected ? colors.onPrimary : colors.textPrimary;
        return (
          <Pressable
            key={o.value}
            testID={`${testIDPrefix}-${o.value}`}
            onPress={() => onChange(o.value)}
            onLayout={onLayout(o.value)}
            role="radio"
            aria-checked={selected}
            aria-label={o.count !== undefined ? `${o.label}, ${o.count}` : o.label}
            style={{
              flexGrow: 1,
              flexShrink: 0,
              flexBasis: need,
              minHeight: 44,
              paddingHorizontal: 8,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.md,
              // until the pill has been measured, paint the chosen option directly so it never looks unselected
              backgroundColor: selected && !target ? colors.primary : 'transparent',
            }}
          >
            <Text numberOfLines={1} style={{ color, fontSize: 14, fontWeight: selected ? '700' : '500', fontFamily: fontFamily.body }}>
              {o.label}
              {o.count !== undefined && <Text style={{ fontWeight: '600', opacity: 0.8 }}>{`  ${o.count}`}</Text>}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
