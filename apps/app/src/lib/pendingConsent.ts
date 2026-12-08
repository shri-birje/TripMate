/**
 * Remembers WHAT a person ticked on the sign-up form, until their first signed-in session.
 *
 * With email confirmation there is no session at the moment of sign-up, so the server cannot record the acceptance yet. This keeps the exact
 * versions the person was shown and agreed to, for up to 24 hours, so that the first signed-in session can record it (source "signup") without
 * asking twice. It is only ever USED if those versions are still the current ones; otherwise the person is asked again. It holds no secret and
 * nothing else about the person. Storage that is unavailable simply means the gate asks on first sign-in.
 */
const KEY = 'tripmate.pending-consent';
export const PENDING_CONSENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PendingConsentValue {
  terms: string;
  privacy: string;
}
interface Stored extends PendingConsentValue {
  at: number;
}
export interface PendingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): PendingStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function createPendingConsent(storage: PendingStorage | null = browserStorage(), now: () => number = () => Date.now()) {
  let memory: Stored | null = null;
  const read = (): Stored | null => {
    try {
      const raw = storage?.getItem(KEY);
      if (raw) {
        const p = JSON.parse(raw) as Partial<Stored>;
        if (typeof p.terms === 'string' && typeof p.privacy === 'string' && typeof p.at === 'number') return p as Stored;
      }
    } catch {
      /* unreadable: treated as nothing remembered */
    }
    return memory;
  };
  return {
    remember(v: PendingConsentValue) {
      const s: Stored = { ...v, at: now() };
      memory = s;
      try {
        storage?.setItem(KEY, JSON.stringify(s));
      } catch {
        /* memory copy only */
      }
    },
    /** What was ticked, if it is recent and was for exactly the versions now in force; otherwise null. */
    peek(current: { terms: string; privacy: string }): PendingConsentValue | null {
      const s = read();
      if (!s || now() - s.at > PENDING_CONSENT_MAX_AGE_MS) return null;
      if (s.terms !== current.terms || s.privacy !== current.privacy) return null;
      return { terms: s.terms, privacy: s.privacy };
    },
    clear() {
      memory = null;
      try {
        storage?.removeItem(KEY);
      } catch {
        /* nothing to do */
      }
    },
  };
}

export const pendingConsent = createPendingConsent();
