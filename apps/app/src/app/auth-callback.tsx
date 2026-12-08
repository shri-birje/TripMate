import * as Linking from 'expo-linking';
import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { LoadingScreen } from '../components/StatusScreens';
import { useAuth } from '../features/auth/AuthProvider';
import { callbackDestination } from '../features/auth/callbackDestination';
import { resumeGoogleCallback } from '../features/auth/googleAuth';
import { supabase } from '../lib/supabase';
import { pendingInvite } from '../lib/pendingInvite';

/**
 * The address Google sends the person back to (through Supabase). The Supabase client finishes the sign-in itself (web: it reads the one-time
 * code from the address; phone: the sign-in code is exchanged by the Continue with Google button's own flow). This screen waits and then
 * moves on: the remembered invitation if there is one, otherwise home when signed in, sign-in if it did not work.
 *
 * Phone only: if Android ended the app's process while the system browser was open, the return address restarts the app and no button flow is
 * waiting any more. Then this screen hands the one-time code (read only from OUR exact address, used once) to the exchange; the verifier is still in secure storage.
 * The code is never shown or logged.
 */
export default function AuthCallback() {
  const { state } = useAuth();
  const url = Linking.useLinkingURL();
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web' || !supabase || state.status === 'loading' || state.status === 'signedIn') return;
    setResuming(true);
    void resumeGoogleCallback(supabase.auth, url, Linking.createURL('auth-callback')).finally(() => setResuming(false));
  }, [url, state.status]);

  if (state.status === 'loading' || resuming) return <LoadingScreen />;
  return <Redirect href={callbackDestination(state.status === 'signedIn', pendingInvite.peek())} />;
}
