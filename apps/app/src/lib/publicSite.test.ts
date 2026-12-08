import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Linking: { openURL: vi.fn() }, Platform: { OS: 'web' } }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { INFO_ORDER } from '../features/site/siteContent';
import { buildInfoUrl, isUnreachableFromPhone, normalizeSiteUrl, planInfoOpen } from './publicSite';

describe('normalizeSiteUrl', () => {
  it('trims, drops trailing slashes, query and fragment', () => {
    expect(normalizeSiteUrl('  https://example.org/app/?a=1#x ')).toBe('https://example.org/app');
    expect(normalizeSiteUrl('https://example.org/')).toBe('https://example.org');
  });
  it('rejects empty and non-http values', () => {
    expect(normalizeSiteUrl(undefined)).toBeNull();
    expect(normalizeSiteUrl('  ')).toBeNull();
    expect(normalizeSiteUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeSiteUrl('not a url')).toBeNull();
  });
});

describe('isUnreachableFromPhone', () => {
  it.each(['http://localhost:8081', 'http://127.0.0.1', 'http://10.0.2.2:8081', 'http://0.0.0.0:8081', 'http://169.254.1.1'])('%s is unreachable', (u) => {
    expect(isUnreachableFromPhone(u)).toBe(true);
  });
  it.each(['https://example.org', 'https://172.32.0.1', 'https://8.8.8.8', 'http://192.168.0.5:8082', 'http://10.1.2.3:8082', 'http://172.20.0.2:8082'])('%s is reachable', (u) => {
    expect(isUnreachableFromPhone(u)).toBe(false);
  });
});

describe('buildInfoUrl', () => {
  it('joins without double slashes', () => {
    expect(buildInfoUrl('https://example.org/', 'privacy')).toBe('https://example.org/info/privacy');
    expect(buildInfoUrl('https://example.org/site', 'photo-credits')).toBe('https://example.org/site/info/photo-credits');
  });
});

describe('planInfoOpen', () => {
  it('web: configured URL wins, else the page origin', () => {
    expect(planInfoOpen({ os: 'web', configuredSiteUrl: 'https://example.org', origin: 'http://localhost:8081', page: 'terms' })).toEqual({ kind: 'external', url: 'https://example.org/info/terms' });
    expect(planInfoOpen({ os: 'web', origin: 'http://localhost:8081', page: 'terms' })).toEqual({ kind: 'external', url: 'http://localhost:8081/info/terms' });
  });
  it('web: nothing usable falls back to the in-app route', () => {
    expect(planInfoOpen({ os: 'web', page: 'about' })).toEqual({ kind: 'internal', route: '/info/about' });
  });
  it('native: opens the configured public site externally', () => {
    expect(planInfoOpen({ os: 'android', configuredSiteUrl: 'https://example.org', page: 'help' })).toEqual({ kind: 'external', url: 'https://example.org/info/help' });
  });
  it('native: no URL, or a URL a phone cannot reach, uses the in-app page', () => {
    expect(planInfoOpen({ os: 'ios', page: 'help' })).toEqual({ kind: 'internal', route: '/info/help' });
    expect(planInfoOpen({ os: 'android', configuredSiteUrl: 'http://localhost:8081', page: 'help' })).toEqual({ kind: 'internal', route: '/info/help' });
    expect(planInfoOpen({ os: 'android', configuredSiteUrl: 'garbage', page: 'help' })).toEqual({ kind: 'internal', route: '/info/help' });
  });
});

describe('native fallback decision (physical phone)', () => {
  it('a LAN address on the same Wi-Fi opens in the phone browser; emulator/loopback aliases fall back in app', () => {
    expect(planInfoOpen({ os: 'android', configuredSiteUrl: 'http://192.168.0.5:8082', page: 'about' })).toEqual({ kind: 'external', url: 'http://192.168.0.5:8082/info/about' });
    expect(planInfoOpen({ os: 'android', configuredSiteUrl: 'http://10.0.2.2:8082', page: 'about' })).toEqual({ kind: 'internal', route: '/info/about' });
  });
  it('no information page links to the unlinked Contact draft', () => {
    expect(INFO_ORDER).not.toContain('contact');
  });
});
