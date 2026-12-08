import type { PendingStorage } from './pendingInvite';

/** Website (and tests): the browser's localStorage, or nothing when it is blocked. The phone uses pendingInviteStorage.native.ts. */
export function defaultPendingStorage(): PendingStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}
