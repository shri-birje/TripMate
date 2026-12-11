import { describe, expect, it } from 'vitest';
import { isRateLimited } from './rateLimit';

describe('isRateLimited', () => {
  it('recognises the database code, the status and the message', () => {
    expect(isRateLimited({ code: 'PT429', message: 'x' })).toBe(true);
    expect(isRateLimited({ status: 429 })).toBe(true);
    expect(isRateLimited({ message: 'rate_limited' })).toBe(true);
  });
  it('ignores everything else', () => {
    expect(isRateLimited(null)).toBe(false);
    expect(isRateLimited({ code: '23514', message: 'check violation' })).toBe(false);
  });
});
