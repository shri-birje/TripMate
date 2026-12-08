import { isInviteToken } from '@tripmate/core';

/** Where /auth-callback goes next. Only a well-formed invite token (never an address from the URL) can pick the path, so it cannot be an open redirect. */
export function callbackDestination(signedIn: boolean, pendingToken: string | null): string {
  if (!signedIn) return '/sign-in';
  return isInviteToken(pendingToken) ? `/join/${pendingToken}` : '/';
}
