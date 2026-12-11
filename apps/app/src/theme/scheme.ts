import { LEGACY_THEME_PREFERENCE, isThemePreference, type ThemePreference } from '@tripmate/core';

/** What is actually painted. */
export type Scheme = 'light' | 'dark';

/** What a person can choose, and what is painted: Light or Dark. (There is no "System" option any more.) */
export type Preference = ThemePreference;

/** A device with no stored choice starts Light. */
export const DEFAULT_PREFERENCE: Preference = 'light';

/** Reads any stored/account value as a choice, or null when unusable. */
export function parsePreference(value: unknown): Preference | null {
  return isThemePreference(value) ? value : null;
}

/**
 * Reads a saved value, including one written by an older version. The retired "system" becomes the device's CURRENT Light or Dark once
 * (and is then saved as that explicit choice, see loadDevicePreference). Anything else that is not Light or Dark is unusable (null).
 */
export function normalizeStoredPreference(value: unknown, deviceScheme?: string | null): Preference | null {
  if (value === LEGACY_THEME_PREFERENCE) return deviceScheme === 'dark' ? 'dark' : 'light';
  return parsePreference(value);
}

/**
 * The account value to adopt on a device that has no choice of its own. The database column defaults to 'light' for every new
 * profile, so 'light' cannot be told apart from a real choice and is NOT adopted (the device then starts Light anyway). Only 'dark' is
 * ever stored by an explicit pick, so it is adopted.
 */
export function adoptableAccountPreference(value: unknown): Preference | null {
  return value === 'dark' ? 'dark' : null;
}

// ---- remembering the choice on this device ---------------------------------

export const THEME_STORAGE_KEY = 'tripmate.theme-preference';

export interface SimpleStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/**
 * Reads the choice saved on this device; null when there is none (first visit, corrupt value, broken storage). A value saved by an older
 * version as "system" is turned into the device's current Light or Dark and saved again as that explicit choice, once.
 */
export async function loadDevicePreference(store: SimpleStore, deviceScheme?: string | null): Promise<Preference | null> {
  try {
    const raw = await store.getItem(THEME_STORAGE_KEY);
    const pref = normalizeStoredPreference(raw, deviceScheme);
    if (pref && raw === LEGACY_THEME_PREFERENCE) await saveDevicePreference(store, pref);
    return pref;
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
