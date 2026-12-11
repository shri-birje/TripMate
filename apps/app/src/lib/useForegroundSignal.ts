import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

/** Calls `onSignal` when the app comes back to the foreground / the browser tab becomes visible / the network returns. Returns nothing; cleans up itself. */
export function useForegroundSignal(onSignal: () => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    if (Platform.OS === 'web') {
      if (typeof document === 'undefined') return;
      const visible = () => document.visibilityState === 'visible' && onSignal();
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('online', onSignal);
      return () => {
        document.removeEventListener('visibilitychange', visible);
        window.removeEventListener('online', onSignal);
      };
    }
    const sub = AppState.addEventListener('change', (s) => s === 'active' && onSignal());
    return () => sub.remove();
  }, [onSignal, enabled]);
}

/** True while the page/app is in the foreground (used to skip timer ticks in the background). */
export function isForeground(): boolean {
  if (Platform.OS === 'web') return typeof document === 'undefined' || document.visibilityState === 'visible';
  return AppState.currentState === 'active';
}
