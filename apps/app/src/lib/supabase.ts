import 'react-native-url-polyfill/auto'; // makes web-address handling complete on phones
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';
import { publicEnv } from './env';
import { sessionStorage } from './sessionStorage';
import { readSupabaseConfig } from './supabaseConfig';
import { withRequestTimeout } from './timeoutFetch';

/**
 * The one Supabase client for the whole app. It uses the PUBLISHABLE key only.
 * If the settings are missing or unsafe (for example a secret key), no client
 * is created and the app shows a clear setup screen instead.
 */
const config = readSupabaseConfig(publicEnv);

export const supabaseConfigError: string | null = config.ok ? null : config.message;

export const supabase: SupabaseClient | null = config.ok
  ? createClient(config.url, config.key, {
      // every request ends: a hung connection becomes an ordinary network failure instead of an endless spinner
      global: { fetch: withRequestTimeout((input, init) => fetch(input, init)) },
      auth: {
        storage: sessionStorage,
        persistSession: true, // stay signed in after closing the app
        autoRefreshToken: true, // quietly renew the short-lived access token
        detectSessionInUrl: Platform.OS === 'web', // lets the website finish the "confirm your email" link and the Google return
        // PKCE: sign-in links return a one-time code that only this device can exchange (needed for Continue with Google).
        // A confirm-email link opened on a DIFFERENT device still confirms the address; the person then signs in normally.
        flowType: 'pkce',
      },
    })
  : null;

/**
 * Set the moment Supabase reports a PASSWORD RECOVERY session. It is registered here, right after the client is created, because on the
 * website the client exchanges the recovery code from the address during its own start-up, before any screen exists to listen.
 * Only a genuine exchange (this browser holds the matching one-time verifier) sets it, so a crafted address cannot.
 * It carries no token and no code.
 */
export const recoverySignal = { seen: false };
if (supabase) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') recoverySignal.seen = true;
  });
}

// On phones, background apps cannot refresh tokens reliably: pause while hidden, resume when shown.
if (supabase && Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void supabase.auth.startAutoRefresh();
    else void supabase.auth.stopAutoRefresh();
  });
}
