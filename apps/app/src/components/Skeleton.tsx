import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Animated, Easing, View, type DimensionValue, type ViewStyle } from 'react-native';
import { useReducedMotion } from '../theme/motion';
import { useTheme } from '../theme/ThemeProvider';
import { radius, spacing } from '../theme/tokens';

/**
 * Skeleton loaders: calm grey shapes in the place of content that is still loading, in the Evergreen tones. One gentle pulse is shared by every
 * shape inside a <SkeletonGroup> (not a bright shimmer), and it stops completely with the reduced-motion setting.
 *
 * Accessibility: the group is announced once as "<label>" (a polite progress indicator); the shapes themselves are hidden from screen readers.
 */
const PulseContext = createContext<Animated.Value | null>(null);

export function SkeletonGroup({ label, testID, children, style }: { label: string; testID?: string; children: ReactNode; style?: ViewStyle }) {
  const reduced = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);
  return (
    <PulseContext.Provider value={pulse}>
      <View testID={testID} accessible accessibilityRole="progressbar" accessibilityLabel={label} aria-label={label} aria-busy style={style}>
        {children}
      </View>
    </PulseContext.Provider>
  );
}

/** One grey shape. `width` may be a number or a percentage. */
export function SkeletonBlock({ width = '100%', height = 14, round = radius.md, style }: { width?: DimensionValue; height?: number; round?: number; style?: ViewStyle }) {
  const { colors } = useTheme();
  const pulse = useContext(PulseContext);
  const opacity = pulse ? pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }) : 0.8;
  return (
    <Animated.View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width, height, borderRadius: round, backgroundColor: colors.surface2, opacity }, style]}
    />
  );
}

/** Lines of text, the last one shorter. */
export function SkeletonText({ lines = 2, widths, gap = 8 }: { lines?: number; widths?: DimensionValue[]; gap?: number }) {
  return (
    <View style={{ gap }}>
      {Array.from({ length: lines }, (_, i) => (
        <SkeletonBlock key={i} height={12} width={widths?.[i] ?? (i === lines - 1 && lines > 1 ? '60%' : '100%')} />
      ))}
    </View>
  );
}

/** The shape of a card on a card surface (white in Light, dark grey in Dark). */
export function SkeletonCard({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const { colors } = useTheme();
  return (
    <View style={[{ backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm, borderWidth: 1, borderColor: colors.border }, style]}>{children}</View>
  );
}
