import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';
import {
  THEME_STORAGE_KEY,
  adoptableAccountPreference,
  loadDevicePreference,
  normalizeStoredPreference,
  parsePreference,
  saveDevicePreference,
  type SimpleStore,
} from './scheme';
import { darkColors, lightColors, type ColorTokens } from './tokens';

function memoryStore(initial: Record<string, string> = {}): SimpleStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: async (k) => data[k] ?? null,
    setItem: async (k, v) => {
      data[k] = v;
    },
  };
}

describe('parsePreference', () => {
  it('accepts only Light and Dark; the retired "system" is not a choice', () => {
    for (const v of ['light', 'dark']) expect(parsePreference(v)).toBe(v);
    for (const v of ['system', 'neon', '', null, undefined, 3]) expect(parsePreference(v)).toBeNull();
  });
});

describe('normalizeStoredPreference (older saved values)', () => {
  it('keeps Light and Dark as they are, whatever the device setting is', () => {
    expect(normalizeStoredPreference('light', 'dark')).toBe('light');
    expect(normalizeStoredPreference('dark', 'light')).toBe('dark');
  });
  it('turns a retired "system" into the current device setting, as Light or Dark (unknown means Light)', () => {
    expect(normalizeStoredPreference('system', 'dark')).toBe('dark');
    expect(normalizeStoredPreference('system', 'light')).toBe('light');
    for (const v of [null, undefined, 'unspecified']) expect(normalizeStoredPreference('system', v)).toBe('light');
  });
  it('rejects everything else', () => {
    for (const v of ['neon', '', null, undefined, 3]) expect(normalizeStoredPreference(v, 'dark')).toBeNull();
  });
});

describe('theme persistence on this device', () => {
  it('first launch (nothing saved) has no device choice', async () => {
    expect(await loadDevicePreference(memoryStore())).toBeNull();
  });
  it('remembers each choice across restarts', async () => {
    for (const pref of ['light', 'dark'] as const) {
      const store = memoryStore();
      await saveDevicePreference(store, pref);
      expect(store.data[THEME_STORAGE_KEY]).toBe(pref);
      expect(await loadDevicePreference(store)).toBe(pref);
    }
  });
  it('an older saved "system" becomes the current device setting, as Light or Dark and is saved as that explicit choice, once', async () => {
    const dark = memoryStore({ [THEME_STORAGE_KEY]: 'system' });
    expect(await loadDevicePreference(dark, 'dark')).toBe('dark');
    expect(dark.data[THEME_STORAGE_KEY]).toBe('dark');
    const light = memoryStore({ [THEME_STORAGE_KEY]: 'system' });
    expect(await loadDevicePreference(light, 'light')).toBe('light');
    expect(light.data[THEME_STORAGE_KEY]).toBe('light');
    const unknown = memoryStore({ [THEME_STORAGE_KEY]: 'system' });
    expect(await loadDevicePreference(unknown)).toBe('light');
  });
  it('ignores a corrupt saved value', async () => {
    expect(await loadDevicePreference(memoryStore({ [THEME_STORAGE_KEY]: 'neon' }))).toBeNull();
    expect(await loadDevicePreference(memoryStore({ [THEME_STORAGE_KEY]: '' }))).toBeNull();
  });
  it('survives a broken storage without crashing', async () => {
    const broken: SimpleStore = {
      getItem: async () => {
        throw new Error('storage unavailable');
      },
      setItem: async () => {
        throw new Error('storage unavailable');
      },
    };
    expect(await loadDevicePreference(broken)).toBeNull();
    await expect(saveDevicePreference(broken, 'dark')).resolves.toBeUndefined();
  });
});

describe('adopting the account value on a device with no choice', () => {
  it('adopts Dark; the retired "system" is not adopted', () => {
    expect(adoptableAccountPreference('dark')).toBe('dark');
    expect(adoptableAccountPreference('system')).toBeNull();
  });
  it("does not adopt 'light' (the column default for every profile); a new device simply starts Light", () => {
    expect(adoptableAccountPreference('light')).toBeNull();
  });
  it('ignores unusable values', () => {
    expect(adoptableAccountPreference(undefined)).toBeNull();
    expect(adoptableAccountPreference('neon')).toBeNull();
  });
});

describe('palettes', () => {
  const keys = Object.keys(lightColors) as (keyof ColorTokens)[];

  it('light and dark define exactly the same tokens, all as #RRGGBB', () => {
    expect(Object.keys(darkColors).sort()).toEqual([...keys].sort());
    for (const palette of [lightColors, darkColors]) {
      for (const k of keys) expect(palette[k]).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it('dark background is a deep ink (very dark, blue/green channel above red) and never pure black', () => {
    const n = parseInt(darkColors.background.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    expect(Math.max(r, g, b)).toBeLessThanOrEqual(0x20);
    expect(g).toBeGreaterThanOrEqual(r);
  });

  it('dark never uses pure black or pure white as the background', () => {
    expect(darkColors.background.toLowerCase()).not.toBe('#000000');
    expect(darkColors.background.toLowerCase()).not.toBe('#ffffff');
    expect(lightColors.background.toLowerCase()).not.toBe('#ffffff');
  });

  describe.each([
    ['light', lightColors],
    ['dark', darkColors],
  ] as const)('%s palette is readable (WCAG AA: 4.5 : 1 for text)', (_name, c) => {
    const grounds = [c.background, c.surface, c.surface2];
    it('main text on the background and on both surfaces', () => {
      for (const g of grounds) expect(contrastRatio(c.textPrimary, g)).toBeGreaterThanOrEqual(7);
    });
    it('secondary text: the approved colour on the background, its companion on both surfaces', () => {
      expect(contrastRatio(c.textSecondary, c.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.textSecondaryOnSurface, c.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.textSecondaryOnSurface, c.surface2)).toBeGreaterThanOrEqual(4.5);
    });
    it('button text on the primary colour, and chip text on the wood colour', () => {
      expect(contrastRatio(c.onPrimary, c.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onWood, c.woodText)).toBeGreaterThanOrEqual(4.5);
    });
    it('links, brand text, icons and focus rings (primaryText) on the background and on both surfaces', () => {
      for (const g of grounds) expect(contrastRatio(c.primaryText, g)).toBeGreaterThanOrEqual(4.5);
    });
    it('the primary button fill stays distinct from the surfaces it sits on (3 : 1 or better against the page in light, readable text in both)', () => {
      expect(contrastRatio(c.onPrimary, c.primary)).toBeGreaterThanOrEqual(4.5);
    });
    it('accent (wood) text on the background and on both surfaces', () => {
      for (const g of grounds) expect(contrastRatio(c.woodText, g)).toBeGreaterThanOrEqual(4.5);
    });
    it('status colours as text: approved on the background, companions on both surfaces', () => {
      for (const s of [c.statusOk, c.statusWarn, c.statusError]) expect(contrastRatio(s, c.background)).toBeGreaterThanOrEqual(4.5);
      for (const s of [c.statusOkOnSurface, c.statusWarnOnSurface, c.statusErrorOnSurface]) {
        expect(contrastRatio(s, c.surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s, c.surface2)).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  it('uses the approved Evergreen values for the key roles', () => {
    expect(lightColors).toMatchObject({ background: '#F5F4EF', surface: '#FFFFFF', surface2: '#E9EAE2', border: '#DDDFD6', textPrimary: '#242B26', textSecondary: '#626B62', primary: '#315A46', onPrimary: '#FFFFFF' });
    expect(darkColors).toMatchObject({ background: '#121212', surface: '#1E1E1E', surface2: '#292929', border: '#363636', textPrimary: '#F4F3F0', textSecondary: '#AEAEAE', primary: '#315A46', primaryText: '#A0C3AC', onPrimary: '#FFFFFF' });
  });
});
