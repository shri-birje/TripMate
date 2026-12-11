import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimeoutError, withTimeout } from './withTimeout';

afterEach(() => vi.useRealTimers());

describe('withTimeout', () => {
  it('passes a result through', async () => {
    await expect(withTimeout(Promise.resolve(3), 1000, 'slow')).resolves.toBe(3);
  });
  it('passes a rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('x')), 1000, 'slow')).rejects.toThrow('x');
  });
  it('rejects when the work never settles', async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise(() => {}), 500, 'too slow');
    const check = expect(p).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(501);
    await check;
  });
});
