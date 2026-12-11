import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, useColorScheme, View } from 'react-native';
import {
  DEFAULT_PREFERENCE,
  adoptableAccountPreference,
  loadDevicePreference,
  saveDevicePreference,
  type Preference,
  type Scheme,
  type SimpleStore,
} from './scheme';
import { darkColors, lightColors, type ColorTokens } from './tokens';

interface ThemeContextValue {
  /** What is showing right now: light or dark. */
  scheme: Scheme;
  /** What is selected: light or dark (the same value as `scheme`). */
  preference: Preference;
  colors: ColorTokens;
  /** An explicit choice: changes the theme immediately and remembers it on this device. */
  setPreference: (preference: Preference) => void;
  /**
   * The account's saved value arrived (after sign-in). It is used only if this device has no choice of its own, and then it is
   * remembered on the device so it stays put. Never writes to the account.
   */
  adoptAccountTheme: (value: unknown) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children, store = AsyncStorage }: { children: ReactNode; store?: SimpleStore }) {
  // Only used to turn a retired "system" saved by an older version into Light or Dark once, and to pick the placeholder colour while loading.
  const systemScheme = useColorScheme();
  const [preference, setPreferenceState] = useState<Preference>(DEFAULT_PREFERENCE);
  const [ready, setReady] = useState(false);
  // Whether this device has a choice of its own (saved earlier, or made in this session). A ref: it never needs to redraw anything.
  const deviceChoice = useRef(false);

  useEffect(() => {
    let alive = true;
    void loadDevicePreference(store, systemScheme).then((saved) => {
      if (!alive) return;
      if (saved && !deviceChoice.current) {
        deviceChoice.current = true;
        setPreferenceState(saved);
      }
      setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [store]);

  const setPreference = useCallback(
    (next: Preference) => {
      deviceChoice.current = true;
      setPreferenceState(next);
      void saveDevicePreference(store, next);
    },
    [store],
  );

  const adoptAccountTheme = useCallback(
    (value: unknown) => {
      if (deviceChoice.current) return; // this device's explicit choice takes precedence
      const next = adoptableAccountPreference(value);
      if (!next) return;
      deviceChoice.current = true;
      setPreferenceState(next);
      void saveDevicePreference(store, next);
    },
    [store],
  );

  const scheme: Scheme = preference;
  const colors = scheme === 'dark' ? darkColors : lightColors;
  // Web: keep the document in step with the resolved scheme (the inline script in +html.tsx set the first paint).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const h = document.documentElement;
    h.setAttribute('data-theme', scheme);
    h.style.colorScheme = scheme;
    h.style.backgroundColor = colors.background;
  }, [scheme, colors]);

  const value = useMemo(
    () => ({ preference, scheme, colors, setPreference, adoptAccountTheme }),
    [preference, scheme, colors, setPreference, adoptAccountTheme],
  );

  // Wait for the saved choice before drawing anything. On the web the page background was already set before first paint by the inline
  // script in +html.tsx, so the placeholder is transparent there; on phones it uses the device appearance.
  if (!ready) {
    const bg = Platform.OS === 'web' ? 'transparent' : (systemScheme === 'dark' ? darkColors : lightColors).background;
    return <View style={[StyleSheet.absoluteFill, { backgroundColor: bg }]} />;
  }

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
