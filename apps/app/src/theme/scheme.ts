import { isThemePreference, type ThemePreference } from '@tripmate/core';

/** What is actually painted. */
export type Scheme = 'light' | 'dark';

/** What a person can choose. `system` follows the phone/browser setting live. */
export type Preference = ThemePreference;

/** New users with no stored choice follow the device. */
export const DEFAULT_PREFERENCE: Preference = 'system';

/** Reads any stored/account value as a choice, or null when unusable. */
export function parsePreference(value: unknown): Preference | null {
  return isThemePreference(value) ? value : null;
}

/** Turns a choice plus the device setting into Light or Dark. An unknown device setting means Light. */
export function resolveScheme(preference: Preference, systemScheme?: string | null): Scheme {
  if (preference === 'system') return systemScheme === 'dark' ? 'dark' : 'light';
  return preference;
}

/**
 * The account value to adopt on a device that has no choice of its own. The database column defaults to 'light' for every new
 * profile, so 'light' cannot be told apart from a real choice and is NOT adopted (the device then follows System). 'dark' and
 * 'system' are only ever stored by an explicit pick, so they are adopted.
 */
export function adoptableAccountPreference(value: unknown): Preference | null {
  return value === 'dark' || value === 'system' ? value : null;
}

// ---- remembering the choice on this device ---------------------------------

export const THEME_STORAGE_KEY = 'tripmate.theme-preference';

export interface SimpleStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** Reads the choice saved on this device; null when there is none (first visit, corrupt value, broken storage). */
export async function loadDevicePreference(store: SimpleStore): Promise<Preference | null> {
  try {
    return parsePreference(await store.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Saves the choice. A storage failure must never break the app, so it is swallowed. */
export async function saveDevicePreference(store: SimpleStore, preference: Preference): Promise<void> {
  try {
    await store.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    /* the choice still applies for this session */
  }
}
