import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Easing, type ViewStyle } from 'react-native';
import { useReducedMotion } from '../theme/motion';

/**
 * Fades and slides its content in a few pixels, after `index * step` milliseconds, so a row of items arrives one after another.
 * With reduced motion the content simply appears. Runs once, when the item first appears.
 */
export function StaggerIn({ index = 0, step = 45, distance = 8, children, style }: { index?: number; step?: number; distance?: number; children: ReactNode; style?: ViewStyle }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      v.setValue(1);
      return;
    }
    const a = Animated.timing(v, { toValue: 1, duration: 220, delay: index * step, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, []);
  return (
    <Animated.View style={[{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) }] }, style]}>{children}</Animated.View>
  );
}
