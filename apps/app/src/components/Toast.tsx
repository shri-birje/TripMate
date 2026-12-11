import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { duration, useReducedMotion } from '../theme/motion';
import { radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { AppText } from './AppText';
import { StatusGlyph } from './Banner';

export const TOAST_MS = 2000;

interface ToastApi {
  /** A short, self-dismissing confirmation (about two seconds). Failures belong in a Banner next to the action, not here. */
  show(message: string, kind?: 'success' | 'info'): void;
}
const Ctx = createContext<ToastApi>({ show: () => {} });
export const useToast = (): ToastApi => useContext(Ctx);

/**
 * One toast at a time, drawn over the screen (absolutely positioned, so it never moves the layout), announced politely to screen readers,
 * in the current theme, gone after TOAST_MS. A new message replaces the old one and restarts the timer.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [toast, setToast] = useState<{ id: number; message: string; kind: 'success' | 'info' } | null>(null);
  const t = useRef(new Animated.Value(0)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const show = useCallback<ToastApi['show']>((message, kind = 'success') => {
    if (timer.current) clearTimeout(timer.current);
    seq.current += 1;
    setToast({ id: seq.current, message, kind });
    timer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  const api = useMemo(() => ({ show }), [show]);

  useEffect(() => {
    if (!toast) return;
    t.setValue(reduced ? 1 : 0);
    if (!reduced) Animated.timing(t, { toValue: 1, duration: duration('tab', false), easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [toast?.id, reduced, t]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <Ctx.Provider value={api}>
      {children}
      {toast && (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 88, alignItems: 'center', paddingHorizontal: spacing.md }}>
          <Animated.View
            testID="toast"
            role="status"
            aria-live="polite"
            style={{
              opacity: t,
              transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              maxWidth: 420,
              paddingVertical: spacing.sm + 2,
              paddingHorizontal: spacing.md,
              borderRadius: radius.lg,
              backgroundColor: colors.textPrimary,
            }}
          >
            <StatusGlyph kind={toast.kind} color={colors.background} size={16} />
            <AppText variant="small" style={{ color: colors.background, fontWeight: '600', flexShrink: 1 }}>{toast.message}</AppText>
          </Animated.View>
        </View>
      )}
    </Ctx.Provider>
  );
}
