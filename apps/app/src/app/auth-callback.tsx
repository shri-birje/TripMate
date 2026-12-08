import { Redirect } from 'expo-router';
import { LoadingScreen } from '../components/StatusScreens';
import { useAuth } from '../features/auth/AuthProvider';
import { callbackDestination } from '../features/auth/callbackDestination';
import { pendingInvite } from '../lib/pendingInvite';

/**
 * The address Google sends the person back to (through Supabase). The Supabase client finishes the sign-in itself (web: it reads the one-time
 * code from the address; phone: the sign-in code is exchanged by the Continue with Google button's own flow). This screen only waits and then
 * moves on: the remembered invitation if there is one, otherwise home when signed in, sign-in if it did not work. It reads and shows nothing from the address.
 */
export default function AuthCallback() {
  const { state } = useAuth();
  if (state.status === 'loading') return <LoadingScreen />;
  return <Redirect href={callbackDestination(state.status === 'signedIn', pendingInvite.peek())} />;
}
