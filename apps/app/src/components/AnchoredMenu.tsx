import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Animated, Easing, Modal, Pressable, useWindowDimensions, View } from 'react-native';
import { duration, useReducedMotion } from '../theme/motion';
import { useTheme } from '../theme/ThemeProvider';
import { radius, spacing } from '../theme/tokens';
import { AppText } from './AppText';
import { Icon, type IconName } from './Icon';

/**
 * A small floating menu that opens next to the button that opened it (not a drawer). Tapping outside, Back (Android) or Escape (web) closes it.
 * `anchorRef` is the button; the menu sits just below it, aligned to its right edge.
 */
export function AnchoredMenu({ visible, anchorRef, onClose, children, testID, label }: { visible: boolean; anchorRef: RefObject<ComponentRef<typeof View> | null>; onClose: () => void; children: ReactNode; testID?: string; label: string }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { width } = useWindowDimensions();
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const v = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) {
      setPos(null);
      v.setValue(0);
      return;
    }
    anchorRef.current?.measureInWindow((x, y, w, h) => setPos({ top: y + h + 6, right: Math.max(8, width - (x + w)) }));
  }, [visible, anchorRef, width, v]);

  useEffect(() => {
    if (!pos) return;
    const a = Animated.timing(v, { toValue: 1, duration: duration('tab', reduced), easing: Easing.out(Easing.cubic), useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [pos, reduced, v]);

  if (!visible) return null;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Pressable testID={testID ? `${testID}-backdrop` : undefined} accessibilityLabel="Close menu" onPress={onClose} style={{ flex: 1 }}>
        {pos && (
          <Animated.View
            testID={testID}
            role="menu"
            aria-label={label}
            style={{
              position: 'absolute',
              top: pos.top,
              right: pos.right,
              minWidth: 208,
              paddingVertical: spacing.xs,
              backgroundColor: colors.surface,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.border,
              opacity: v,
              transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }, { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) }],
              shadowColor: '#000',
              shadowOpacity: 0.18,
              shadowRadius: 14,
              shadowOffset: { width: 0, height: 6 },
              elevation: 8,
            }}
          >
            {children}
          </Animated.View>
        )}
      </Pressable>
    </Modal>
  );
}

/** One row of a menu: an icon and a label, at least 48 px tall. */
export function MenuItem({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      role="menuitem"
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.md, backgroundColor: pressed ? colors.surface2 : 'transparent' })}
    >
      <Icon name={icon} color={colors.textPrimary} size={22} />
      <AppText style={{ color: colors.textPrimary, fontWeight: '600' }}>{label}</AppText>
    </Pressable>
  );
}
