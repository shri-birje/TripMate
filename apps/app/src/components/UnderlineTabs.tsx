import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, PixelRatio, Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import { duration, useReducedMotion } from '../theme/motion';
import { useTheme } from '../theme/ThemeProvider';
import { fontFamily } from '../theme/fonts';
import { fontSize } from '../theme/tokens';

interface Option<T extends string> {
  value: T;
  label: string;
  /** Spoken label if it should say more than the visible one (for example with a count). */
  accessibilityLabel?: string;
  /** A small count shown beside the label (for example payments waiting for the person). Hidden when 0 or missing. */
  badge?: number;
}

interface Props<T extends string> {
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
 * Text tabs with a forest-green underline that SLIDES to the chosen tab (220 ms ease-out; instant with reduced motion).
 * Tabs share the width equally. With four tabs the labels use a slightly smaller size, and when the four labels cannot fit on one line
 * (a narrow window or a large text size) the tabs wrap onto two lines of two instead of overflowing or shrinking the text further.
 * The badge sits at the label's top corner so it never takes width from the label.
 */
export function UnderlineTabs<T extends string>({ label, options, value, onChange, testIDPrefix }: Props<T>) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const target = boxes[value];

  const size = options.length >= 4 ? 14 : fontSize.body;
  const scale = Math.max(1, PixelRatio.getFontScale());
  // The widest label decides the width every tab needs (an estimate of bold text, grown by the person's text-size setting).
  const need = Math.ceil(Math.max(...options.map((o) => o.label.length)) * size * 0.54 * scale) + 6;

  useEffect(() => {
    if (!target) return;
    const bottom = target.y + target.height - 3;
    if (!placed.current || reduced) {
      x.setValue(target.x);
      y.setValue(bottom);
      w.setValue(target.width);
      placed.current = true;
      return;
    }
    const config = { duration: duration('tab', reduced), easing: Easing.out(Easing.cubic), useNativeDriver: false };
    const anim = Animated.parallel([Animated.timing(x, { toValue: target.x, ...config }), Animated.timing(y, { toValue: bottom, ...config }), Animated.timing(w, { toValue: target.width, ...config })]);
    anim.start();
    return () => anim.stop();
  }, [target?.x, target?.y, target?.width, target?.height, reduced, x, y, w]); // eslint-disable-line react-hooks/exhaustive-deps

  const onTabLayout = (v: string) => (e: LayoutChangeEvent) => {
    const { x: ox, y: oy, width, height } = e.nativeEvent.layout;
    setBoxes((prev) => {
      const old = prev[v];
      return old && old.x === ox && old.y === oy && old.width === width && old.height === height ? prev : { ...prev, [v]: { x: ox, y: oy, width, height } };
    });
  };

  return (
    <View role="tablist" aria-label={label} testID={`${testIDPrefix}-tabs`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'stretch' }}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            testID={`${testIDPrefix}-${o.value}`}
            onPress={() => onChange(o.value)}
            onLayout={onTabLayout(o.value)}
            role="tab"
            aria-label={o.accessibilityLabel ?? o.label}
            aria-selected={selected}
            // equal width; the basis is what makes the row wrap (two by two) instead of overflowing when the labels cannot fit
            style={{ flexGrow: 1, flexShrink: 0, flexBasis: need, minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingBottom: 3 }}
          >
            <View style={{ maxWidth: '100%' }}>
              <Text
                numberOfLines={1}
                style={{ color: selected ? colors.textPrimary : colors.textSecondary, fontSize: size, fontWeight: selected ? '700' : '500', fontFamily: fontFamily.body }}
              >
                {o.label}
              </Text>
              {o.badge !== undefined && o.badge > 0 && (
                <View
                  aria-hidden
                  testID={`${testIDPrefix}-${o.value}-badge`}
                  style={{ position: 'absolute', top: -8, right: -14, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Text style={{ color: colors.onPrimary, fontSize: 11, fontWeight: '700', fontFamily: fontFamily.body }}>{o.badge > 99 ? '99+' : String(o.badge)}</Text>
                </View>
              )}
            </View>
          </Pressable>
        );
      })}
      {/* the sliding underline */}
      {target && <Animated.View pointerEvents="none" style={{ position: 'absolute', left: x, top: y, width: w, height: 3, borderRadius: 2, backgroundColor: colors.primaryText }} />}
    </View>
  );
}
