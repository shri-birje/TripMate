import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../../lib/chunkedStorage';
import { RECOVERY_MAX_AGE_MS, createRecoveryMarker } from './recoveryMarker';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(k) {
      return data.get(k) ?? null;
    },
    async setItem(k, v) {
      data.set(k, v);
    },
    async removeItem(k) {
      data.delete(k);
    },
  };
}

describe('recovery marker (a recovery session survives a restart as a recovery session)', () => {
  it('is none until marked, active after, and none after clear', async () => {
    const m = createRecoveryMarker(memoryStore());
    expect(await m.status()).toBe('none');
    await m.mark();
    expect(await m.status()).toBe('active');
    await m.clear();
    expect(await m.status()).toBe('none');
  });
  it('expires after an hour, so an abandoned recovery session is ended rather than resumed', async () => {
    let t = 1_000_000;
    const m = createRecoveryMarker(memoryStore(), () => t);
    await m.mark();
    t += RECOVERY_MAX_AGE_MS - 1;
    expect(await m.status()).toBe('active');
    t += 2;
    expect(await m.status()).toBe('expired');
  });
  it('does not trust a marker from the future or an unreadable one', async () => {
    const s = memoryStore();
    const m = createRecoveryMarker(s, () => 1_000_000);
    s.data.set('tripmate.recovery-session', String(1_000_000 + 10 * 60_000));
    expect(await m.status()).toBe('expired');
    s.data.set('tripmate.recovery-session', 'garbage');
    expect(await m.status()).toBe('expired');
  });
  it('stores only a timestamp (no token, no code)', async () => {
    const s = memoryStore();
    await createRecoveryMarker(s, () => 42).mark();
    expect([...s.data.values()]).toEqual(['42']);
  });
  it('survives a broken store without throwing', async () => {
    const broken: KeyValueStore = {
      async getItem() {
        throw new Error('locked');
      },
      async setItem() {
        throw new Error('locked');
      },
      async removeItem() {
        throw new Error('locked');
      },
    };
    const m = createRecoveryMarker(broken);
    await expect(m.mark()).resolves.toBeUndefined();
    expect(await m.status()).toBe('none');
    await expect(m.clear()).resolves.toBeUndefined();
  });
});
