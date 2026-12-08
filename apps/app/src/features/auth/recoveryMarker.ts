import type { KeyValueStore } from '../../lib/chunkedStorage';

/**
 * Remembers that the saved session is a PASSWORD RECOVERY session, so that after the app or the browser tab restarts it still only
 * lets the person set a new password and is never mistaken for a normal sign-in (which would open Home without a password).
 *
 * It holds only a timestamp (no token, no code). A recovery session is short-lived: after an hour the marker is `expired` and the
 * app ends the session instead of resuming it.
 */
const KEY = 'tripmate.recovery-session';
export const RECOVERY_MAX_AGE_MS = 60 * 60 * 1000;

export type RecoveryMarkerStatus = 'none' | 'active' | 'expired';

export function createRecoveryMarker(store: KeyValueStore, now: () => number = () => Date.now()) {
  return {
    async mark(): Promise<void> {
      try {
        await store.setItem(KEY, String(now()));
      } catch {
        /* the in-memory flag still protects this run; a restart may lose it, and the session then simply expires with Supabase */
      }
    },
    async status(): Promise<RecoveryMarkerStatus> {
      try {
        const raw = await store.getItem(KEY);
        if (!raw) return 'none';
        const at = Number(raw);
        if (!Number.isFinite(at)) return 'expired'; // unreadable marker: do not trust the session
        if (at > now() + 60_000 || now() - at > RECOVERY_MAX_AGE_MS) return 'expired';
        return 'active';
      } catch {
        return 'none';
      }
    },
    async clear(): Promise<void> {
      try {
        await store.removeItem(KEY);
      } catch {
        /* nothing to clear */
      }
    },
  };
}

export type RecoveryMarker = ReturnType<typeof createRecoveryMarker>;
