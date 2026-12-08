import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, ScrollView, Text, View, type LayoutChangeEvent, type ScrollViewInstance, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { duration, useReducedMotion } from '../theme/motion';
import { useTheme } from '../theme/ThemeProvider';
import { radius } from '../theme/tokens';
import { nextIndexForKey, scrollOffsetToReveal } from '../lib/selectorLogic';

export interface SelectorOption<T extends string> {
  value: T;
  label: string;
  /** Spoken label if it should say more than the visible one. */
  accessibilityLabel?: string;
  /** A small count badge at the label's corner (underline variant). Hidden when 0 or missing. */
  badge?: number;
  /** An exact count shown after the label (pill variant). */
  count?: number;
}

interface Props<T extends string> {
  /** Spoken by screen readers, e.g. "Show". */
  label: string;
  options: readonly SelectorOption<T>[];
  value: T;
  onChange: (value: T) => void;
  testIDPrefix: string;
  /** underline = navigation/period tabs with a sliding underline; pill = a tonal track with a sliding filled pill (data modes). */
  variant: 'underline' | 'pill';
}

interface Box {
  x: number;
  width: number;
  height: number;
}

/**
 * The one implementation behind UnderlineTabs and SlidingSegments: a SINGLE ROW that never wraps. When the options fit they share the
 * width equally; when they do not (a narrow phone, a large text size) the row scrolls sideways and the chosen option is brought into
 * view. The sliding indicator is placed from where each option really is, so it follows scrolling, resizing and text size. About 220 to
 * 260 ms, instant with reduced motion. The page itself never scrolls sideways: only this row does.
 */
export function HorizontalSelector<T extends string>({ label, options, value, onChange, testIDPrefix, variant }: Props<T>) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const pill = variant === 'pill';
  const itemRefs = useRef<Record<string, { focus?: () => void } | null>>({});
  const scroller = useRef<ScrollViewInstance>(null);
  const scrollX = useRef(0);
  const [viewW, setViewW] = useState(0);
  const [contentW, setContentW] = useState(0);
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const target = boxes[value];
  const textSize = pill ? (viewW > 0 && viewW < 340 ? 13 : 14) : options.length >= 4 ? 14 : 15;

  // slide the indicator
  useEffect(() => {
    if (!target) return;
    if (!placed.current || reduced) {
      x.setValue(target.x);
      w.setValue(target.width);
      placed.current = true;
      return;
    }
    const config = { duration: duration('tab', reduced) + (pill ? 20 : 0), easing: Easing.out(Easing.cubic), useNativeDriver: false };
    const anim = Animated.parallel([Animated.timing(x, { toValue: target.x, ...config }), Animated.timing(w, { toValue: target.width, ...config })]);
    anim.start();
    return () => anim.stop();
  }, [target?.x, target?.width, reduced, pill, x, w]); // eslint-disable-line react-hooks/exhaustive-deps

  // bring the chosen option into view when it is (even partly) outside the visible part of the row
  useEffect(() => {
    if (!target || viewW === 0) return;
    const to = scrollOffsetToReveal(target.x, target.width, viewW, scrollX.current, contentW);
    if (to !== null) scroller.current?.scrollTo({ x: to, animated: !reduced });
  }, [target?.x, target?.width, viewW, contentW, reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  const onItemLayout = (v: string) => (e: LayoutChangeEvent) => {
    const { x: ox, width, height } = e.nativeEvent.layout;
    setBoxes((prev) => {
      const old = prev[v];
      return old && old.x === ox && old.width === width && old.height === height ? prev : { ...prev, [v]: { x: ox, width, height } };
    });
  };
  /** Scroll so a (keyboard-focused) option is fully visible, without moving the selection. */
  const reveal = (v: string) => {
    const b = boxes[v];
    if (!b || viewW === 0 || pill) return;
    const left = scrollX.current;
    if (b.x < left) scroller.current?.scrollTo({ x: Math.max(0, b.x - 4), animated: !reduced });
    else if (b.x + b.width > left + viewW) scroller.current?.scrollTo({ x: b.x + b.width - viewW + 4, animated: !reduced });
  };
  const onKey = (i: number) => (e: { key: string; preventDefault?: () => void }) => {
    if (pill) return;
    const n = nextIndexForKey(e.key, i, options.length);
    const o = n === null ? undefined : options[n];
    if (!o) return;
    e.preventDefault?.();
    onChange(o.value);
    itemRefs.current[o.value]?.focus?.();
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollX.current = e.nativeEvent.contentOffset.x;
  };

  const row = (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      onScroll={onScroll}
      onContentSizeChange={(w) => setContentW(w)}
      scrollEventThrottle={16}
      onLayout={(e) => setViewW(e.nativeEvent.layout.width)}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ flexDirection: 'row', minWidth: '100%', gap: pill ? 2 : 0 }}
    >
      {pill && target && <Animated.View pointerEvents="none" style={{ position: 'absolute', left: x, top: 0, width: w, height: target.height, borderRadius: radius.md, backgroundColor: colors.primary }} />}
      {options.map((o, i) => {
        const selected = o.value === value;
        const color = pill ? (selected ? colors.onPrimary : colors.textPrimary) : selected ? colors.primaryText : colors.textSecondary;
        return (
          <Pressable
            key={o.value}
            testID={`${testIDPrefix}-${o.value}`}
            ref={(el: unknown) => {
              itemRefs.current[o.value] = el as { focus?: () => void } | null;
            }}
            {...(!pill ? { tabIndex: selected ? 0 : -1, onKeyDown: onKey(i) as never } : {})}
            onPress={() => onChange(o.value)}
            onLayout={onItemLayout(o.value)}
            onFocus={() => reveal(o.value)}
            role={pill ? 'radio' : 'tab'}
            {...(pill ? { 'aria-checked': selected } : { 'aria-selected': selected })}
            aria-label={o.accessibilityLabel ?? (o.count !== undefined ? `${o.label}, ${o.count}` : o.label)}
            style={{
              flexGrow: 1,
              flexShrink: 0,
              minHeight: pill ? 44 : 48,
              paddingHorizontal: pill ? (viewW > 0 && viewW < 340 ? 6 : 14) : 12,
              paddingBottom: pill ? 0 : 3,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.md,
              // until the indicator has been measured, paint the chosen pill directly so it never looks unselected
              backgroundColor: pill && selected && !target ? colors.primary : 'transparent',
            }}
          >
            <View>
              <Text numberOfLines={1} style={{ color, fontSize: textSize, fontWeight: selected ? '700' : '500', fontFamily: fontFamily.body }}>
                {o.label}
                {pill && o.count !== undefined && <Text style={{ fontWeight: '600', opacity: 0.8 }}>{`  ${o.count}`}</Text>}
              </Text>
              {!pill && o.badge !== undefined && o.badge > 0 && (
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
      {!pill && target && <Animated.View testID={`${testIDPrefix}-indicator`} pointerEvents="none" style={{ position: 'absolute', left: x, bottom: 0, width: w, height: 3, borderRadius: 2, backgroundColor: colors.primaryText }} />}
    </ScrollView>
  );

  return (
    <View
      role={pill ? 'radiogroup' : 'tablist'}
      aria-label={label}
      testID={`${testIDPrefix}-${pill ? 'group' : 'tabs'}`}
      style={pill ? { alignSelf: 'stretch', padding: 4, borderRadius: radius.md + 4, backgroundColor: colors.surface2 } : { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'stretch' }}
    >
      <View style={pill ? undefined : { flex: 1, minWidth: 0 }}>{row}</View>
    </View>
  );
}
