import * as SecureStore from 'expo-secure-store';
import type { PendingStorage } from './pendingInvite';

/**
 * Phone: the operating system's secure storage (Android Keystore / iOS Keychain). The invitation token is a secret, and Android may end the
 * app's process while the person is in the system browser (Google sign-in) or their mail app (email confirmation); keeping it here lets the
 * app bring them back to the same invitation after it restarts. The 1-hour expiry and the clear-on-use rules in pendingInvite.ts still apply.
 */
export function defaultPendingStorage(): PendingStorage | null {
  return {
    getItem(key) {
      try {
        return SecureStore.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        SecureStore.setItem(key, value);
      } catch {
        /* kept in memory only for this run */
      }
    },
    removeItem(key) {
      SecureStore.deleteItemAsync(key).catch(() => {
        /* nothing to remove */
      });
    },
  };
}
