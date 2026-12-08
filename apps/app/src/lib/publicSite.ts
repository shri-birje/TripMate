import { Linking, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { publicEnv } from './env';

/**
 * ONE place that decides how a public information page (About, Help, Privacy, Terms, Photo credits) is opened.
 *
 * - Web: a real link to `<site>/info/<page>` that opens in a NEW tab (target _blank, rel noopener noreferrer), so a half-filled form is never lost.
 *   The site is EXPO_PUBLIC_SITE_URL when set, otherwise the page's own origin (works in dev and wherever the site is hosted).
 * - Android / iOS: the device's default browser through Linking.openURL, but only when EXPO_PUBLIC_SITE_URL is set to a public address.
 *   With no (or a loopback / emulator) address nothing broken is opened: the same page is shown inside the app instead.
 * No account data or tokens are ever put in these URLs.
 */
export type InfoPageSlug = 'about' | 'help' | 'privacy' | 'terms' | 'photo-credits';

export type OpenPlan = { kind: 'external'; url: string } | { kind: 'internal'; route: string };

/** Trims, removes trailing slashes and any query or fragment; returns null unless it is an http(s) address. */
export function normalizeSiteUrl(raw: string | undefined | null): string | null {
  const v = raw?.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** True for addresses a physical phone cannot reach (localhost, loopback, emulator alias, unspecified, link-local). */
export function isUnreachableFromPhone(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '10.0.2.2') return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  // Private LAN ranges (10.x, 172.16-31.x, 192.168.x) ARE reachable from a phone on the same Wi-Fi; only loopback, unspecified and link-local are not.
  return a === 127 || a === 0 || (a === 169 && b === 254);
}

export const infoRoute = (page: InfoPageSlug) => `/info/${page}`;

export function buildInfoUrl(base: string, page: InfoPageSlug): string {
  return `${base.replace(/\/+$/, '')}${infoRoute(page)}`;
}

export interface PlanInput {
  os: string;
  configuredSiteUrl?: string | undefined;
  /** window.location.origin on the web. */
  origin?: string | undefined;
  page: InfoPageSlug;
}

export function planInfoOpen({ os, configuredSiteUrl, origin, page }: PlanInput): OpenPlan {
  const configured = normalizeSiteUrl(configuredSiteUrl);
  if (os === 'web') {
    const base = configured ?? normalizeSiteUrl(origin);
    return base ? { kind: 'external', url: buildInfoUrl(base, page) } : { kind: 'internal', route: infoRoute(page) };
  }
  if (configured && !isUnreachableFromPhone(configured)) return { kind: 'external', url: buildInfoUrl(configured, page) };
  return { kind: 'internal', route: infoRoute(page) };
}

export const NEW_TAB_ATTRS = { target: '_blank', rel: 'noopener noreferrer' } as const;

/**
 * Props to spread on a Pressable (web-only `href` / `hrefAttrs` are understood by react-native-web) plus its onPress.
 * On the web the element becomes a real `<a href target=_blank rel="noopener noreferrer">`; on native onPress opens the browser or the in-app page.
 */
export function useInfoLink(): (page: InfoPageSlug) => { onPress: () => void; href?: string; hrefAttrs?: typeof NEW_TAB_ATTRS } {
  const router = useRouter();
  return (page) => {
    const plan = planInfoOpen({
      os: Platform.OS,
      configuredSiteUrl: publicEnv.EXPO_PUBLIC_SITE_URL,
      origin: Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : undefined,
      page,
    });
    if (plan.kind === 'internal') return { onPress: () => router.push(plan.route as never) };
    if (Platform.OS === 'web') return { onPress: () => {}, href: plan.url, hrefAttrs: NEW_TAB_ATTRS }; // the browser follows the anchor
    return { onPress: () => void Linking.openURL(plan.url).catch(() => router.push(infoRoute(page) as never)) };
  };
}
