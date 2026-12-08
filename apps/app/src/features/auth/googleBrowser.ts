import type { AuthBrowser, BrowserResult } from './googleAuth';

/**
 * The phone's system browser for the Google trip, through `expo-web-browser`. That package is loaded only when Google sign-in is used on a
 * phone, so a build without it (or the web build) is unaffected and Google simply reports "not available in this version".
 * The package is a declared dependency (installed with `npx expo install expo-web-browser`); a native build must be rebuilt to include it.
 */
interface WebBrowserModule {
  openAuthSessionAsync(url: string, redirectUrl: string): Promise<{ type: string; url?: string }>;
  maybeCompleteAuthSession?: () => unknown;
}

function load(): WebBrowserModule | null {
  try {
    // A literal require inside try/catch is an OPTIONAL dependency for Metro: if the package is not installed the bundle still builds and this returns null.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-web-browser') as WebBrowserModule;
  } catch {
    return null;
  }
}

export function systemAuthBrowser(): AuthBrowser | null {
  const mod = load();
  if (!mod) return null;
  return {
    async open(url, redirectTo): Promise<BrowserResult> {
      const r = await mod.openAuthSessionAsync(url, redirectTo);
      if (r.type === 'success' && typeof r.url === 'string') return { type: 'success', url: r.url };
      return { type: r.type === 'cancel' || r.type === 'locked' ? (r.type as 'cancel' | 'locked') : 'dismiss' };
    },
  };
}
