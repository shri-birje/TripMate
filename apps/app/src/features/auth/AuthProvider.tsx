import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import * as Linking from 'expo-linking';
import { signInWithGoogle as googleSignIn, type GoogleOutcome } from './googleAuth';
import { systemAuthBrowser } from './googleBrowser';
import { recoverySignal, supabase, supabaseConfigError } from '../../lib/supabase';
import { sessionStorage } from '../../lib/sessionStorage';
import {
  signInWithEmail,
  signOutThisDevice,
  signUpWithEmail,
  type AuthResult,
  type SignUpOutcome,
} from './authService';
import { beginRecovery, cancelRecovery, finishRecovery, nextRecoveringFlag, requestPasswordReset, verifyRecoveryLink } from './passwordRecovery';
import { createRecoveryMarker } from './recoveryMarker';
import { clearAvatarUrlCache } from '../profile/avatarApi';

/**
 * Who is signed in, for the whole app.
 *
 *   loading       checking whether a saved session exists
 *   unconfigured  Supabase settings missing or unsafe (setup screen is shown)
 *   signedOut     nobody signed in
 *   signedIn      a user is signed in
 *   recovering    a password-RECOVERY session: the person followed a reset link and may only choose a new password. It is never treated
 *                 as signed in (the route guard keeps every app screen closed), also after the app or the tab restarts.
 *
 * The route guard (app/_layout.tsx) shows the signed-in screens only for
 * `signedIn` and the sign-in screens only for `signedOut`.
 */
export type AuthState =
  | { status: 'loading' }
  | { status: 'unconfigured'; message: string }
  | { status: 'signedOut' }
  | { status: 'signedIn'; userId: string; email: string | null }
  | { status: 'recovering' };

interface AuthContextValue {
  state: AuthState;
  signUp: (input: unknown) => Promise<AuthResult<SignUpOutcome>>;
  signIn: (input: unknown) => Promise<AuthResult<'signed_in'>>;
  signOut: () => Promise<AuthResult<'signed_out'>>;
  /** Continue with Google (web: leaves the page and returns signed in; phone: system browser). The legal-acceptance gate still applies afterwards. */
  signInWithGoogle: () => Promise<AuthResult<GoogleOutcome>>;
  /** Forgot password: emails a reset link (the same neutral answer for every well-formed address). */
  requestPasswordReset: (input: unknown) => Promise<AuthResult<'sent'>>;
  /** Phone: exchanges the one-time code from the reset link for the recovery session. (The website's client does this by itself.) */
  beginPasswordRecovery: (code: string) => Promise<AuthResult<'ready'>>;
  /** Any device: verifies the token from an email reset link (after the person taps Continue). Starts a recovery session, never a signed-in one. */
  beginTokenPasswordRecovery: (tokenHash: string) => Promise<AuthResult<'ready'>>;
  /** Sets the new password and ends every session of the account; the person then signs in again. */
  completePasswordRecovery: (input: unknown) => Promise<AuthResult<'updated'>>;
  /** Leaves the recovery session without changing anything. */
  cancelPasswordRecovery: () => Promise<AuthResult<'cancelled'>>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const NOT_CONFIGURED: AuthResult<never> = {
  ok: false,
  message: "The app isn't connected to its server yet. Please try again later.",
};

const recoveryMarker = createRecoveryMarker(sessionStorage);

function stateFromSession(session: Session | null, recovering: boolean): AuthState {
  if (!session) return { status: 'signedOut' };
  if (recovering) return { status: 'recovering' };
  return {
    status: 'signedIn',
    userId: session.user.id,
    email: session.user.email ?? null,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>(
    supabase ? { status: 'loading' } : { status: 'unconfigured', message: supabaseConfigError ?? 'Supabase is not configured.' },
  );
  // Whether the saved session is a recovery session. Starts from the signal registered with the client, so a recovery exchange that
  // happened during start-up is not missed.
  const recoveringRef = useRef(recoverySignal.seen);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    let started = false;
    const apply = (session: Session | null) => {
      if (!alive) return;
      if (!session) recoveringRef.current = false;
      setState(stateFromSession(session, recoveringRef.current));
    };

    // 1. Is there a saved session from last time? A recovery session (flagged now, or marked before a restart) stays a recovery session;
    //    one that has outlived its hour is ended instead of resumed. Nothing is shown until this is decided, so Home can never flash up.
    (async () => {
      let session: Session | null = null;
      try {
        session = (await supabase.auth.getSession()).data.session;
      } catch {
        session = null; // unreadable saved session: treat as signed out
      }
      if (session) {
        const marked = await recoveryMarker.status();
        if (marked === 'expired') {
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {
            /* the session is dropped from memory below either way */
          }
          await recoveryMarker.clear();
          recoveringRef.current = false;
          session = null;
        } else if (marked === 'active') {
          recoveringRef.current = true;
        } else if (recoverySignal.seen) {
          recoveringRef.current = true;
          await recoveryMarker.mark();
        }
      } else {
        await recoveryMarker.clear();
      }
      started = true;
      apply(session);
    })();

    // 2. Stay up to date: sign-in, sign-out, token renewal, email-confirmation links, recovery links.
    //    (Only set state in here; calling more Supabase functions inside this callback can deadlock.)
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        queryClient.clear(); // never leave one person's data in memory for the next
        clearAvatarUrlCache();
        recoverySignal.seen = false;
        void recoveryMarker.clear();
      }
      recoveringRef.current = nextRecoveringFlag(event, recoveringRef.current);
      if (event === 'PASSWORD_RECOVERY') void recoveryMarker.mark();
      if (started) apply(session);
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  const signUp = useCallback(async (input: unknown) => {
    if (!supabase) return NOT_CONFIGURED;
    // After clicking the email link the person should land back on this website.
    const redirect = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : undefined;
    return signUpWithEmail(supabase.auth, input, redirect);
  }, []);

  const signIn = useCallback(async (input: unknown) => {
    if (!supabase) return NOT_CONFIGURED;
    return signInWithEmail(supabase.auth, input);
  }, []);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) return NOT_CONFIGURED;
    return googleSignIn(supabase.auth, { platform: Platform.OS === 'web' ? 'web' : 'native', redirectTo: Linking.createURL('auth-callback'), browser: Platform.OS === 'web' ? null : systemAuthBrowser() });
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return NOT_CONFIGURED;
    const result = await signOutThisDevice(supabase.auth);
    if (result.ok) {
      queryClient.clear();
      clearAvatarUrlCache();
    }
    return result;
  }, [queryClient]);

  const requestReset = useCallback(async (input: unknown) => {
    if (!supabase) return NOT_CONFIGURED;
    // The reset link returns to /reset-password, a different address from the Google callback, so the two can never be confused.
    return requestPasswordReset(supabase.auth, input, Linking.createURL('reset-password'));
  }, []);

  const endRecovery = useCallback(async () => {
    recoveringRef.current = false;
    recoverySignal.seen = false;
    await recoveryMarker.clear();
    queryClient.clear();
    clearAvatarUrlCache();
    setState({ status: 'signedOut' });
  }, [queryClient]);

  const beginPasswordRecovery = useCallback(async (code: string) => {
    if (!supabase) return NOT_CONFIGURED;
    return beginRecovery(supabase.auth, code);
  }, []);

  const beginTokenPasswordRecovery = useCallback(async (tokenHash: string) => {
    if (!supabase) return NOT_CONFIGURED;
    // The flag is set BEFORE the token is verified, so the session that verification creates is recorded as a recovery session and never as signed in.
    recoveringRef.current = true;
    await recoveryMarker.mark();
    const result = await verifyRecoveryLink(supabase.auth, tokenHash);
    if (result.ok) setState({ status: 'recovering' });
    else {
      recoveringRef.current = false;
      await recoveryMarker.clear();
    }
    return result;
  }, []);

  const completePasswordRecovery = useCallback(
    async (input: unknown) => {
      if (!supabase) return NOT_CONFIGURED;
      const result = await finishRecovery(supabase.auth, input);
      if (result.ok) await endRecovery();
      return result;
    },
    [endRecovery],
  );

  const cancelPasswordRecovery = useCallback(async () => {
    if (!supabase) return NOT_CONFIGURED;
    const result = await cancelRecovery(supabase.auth);
    if (result.ok) await endRecovery();
    return result;
  }, [endRecovery]);

  const value = useMemo(
    () => ({
      state,
      signUp,
      signIn,
      signOut,
      signInWithGoogle,
      requestPasswordReset: requestReset,
      beginPasswordRecovery,
      beginTokenPasswordRecovery,
      completePasswordRecovery,
      cancelPasswordRecovery,
    }),
    [state, signUp, signIn, signOut, signInWithGoogle, requestReset, beginPasswordRecovery, beginTokenPasswordRecovery, completePasswordRecovery, cancelPasswordRecovery],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in user's id, or null. (A recovery session is not signed in.) */
export function useUserId(): string | null {
  const { state } = useAuth();
  return state.status === 'signedIn' ? state.userId : null;
}
