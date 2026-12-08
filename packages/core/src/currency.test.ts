import { describe, expect, it } from 'vitest';
import { BLOCKED_CURRENCIES, CURRENCIES, SUPPORTED_CURRENCIES, canEditTripCurrency, currencyInfo, currencyLabel, defaultTripCurrency, isSupportedCurrency, searchCurrencies } from './currency';
import { TripCreateSchema } from './trip';
import { formatINR } from './money';

describe('currency catalogue', () => {
  it('keeps the six originally supported currencies', () => {
    for (const c of ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD']) expect(isSupportedCurrency(c)).toBe(true);
  });
  it('has unique codes, all 2-decimal, none of the blocked ones', () => {
    expect(new Set(CURRENCIES.map((c) => c.code)).size).toBe(CURRENCIES.length);
    expect(CURRENCIES.every((c) => c.decimals === 2)).toBe(true);
    for (const b of BLOCKED_CURRENCIES) expect(isSupportedCurrency(b)).toBe(false);
  });
  it('labels a row as code, name and symbol', () => {
    expect(currencyLabel(currencyInfo('INR')!)).toBe('INR — Indian Rupee (₹)');
  });
  it('rejects unsupported currencies in trip validation', () => {
    const base = { name: 'Goa', destination: 'Goa', startDate: '', endDate: '', description: '', budget: '' };
    const bad = (cur: string) => {
      const r = TripCreateSchema.safeParse({ ...base, currency: cur });
      return !r.success && r.error.issues.some((i) => i.path.includes('currency'));
    };
    expect(bad('JPY')).toBe(true);
    expect(bad('GBP')).toBe(false);
  });
  it('formats 2-decimal minor units correctly', () => {
    expect(formatINR(123456, { symbol: false })).toBe('1,234.56');
  });
});

describe('searchCurrencies', () => {
  const codes = (q: string, d?: string) => searchCurrencies(q, d).map((c) => c.code);
  it('finds by name, code and symbol', () => {
    expect(codes('pound')).toContain('GBP');
    expect(codes('gbp')[0]).toBe('GBP');
    expect(codes('£')).toEqual(['GBP']);
    expect(codes('₹')).toEqual(['INR']);
    expect(codes('dollar')).toEqual(expect.arrayContaining(['USD', 'AUD', 'CAD']));
  });
  it('lists everything for a blank query, default first', () => {
    expect(codes('', 'GBP')[0]).toBe('GBP');
    expect(codes('  ')).toHaveLength(SUPPORTED_CURRENCIES.length);
  });
  it('returns nothing for a nonsense query', () => {
    expect(codes('zzzz')).toEqual([]);
  });
});

describe('defaultTripCurrency', () => {
  it('uses the profile, else INR, and a form choice wins', () => {
    expect(defaultTripCurrency('USD')).toBe('USD');
    expect(defaultTripCurrency('XXX')).toBe('INR');
    expect(defaultTripCurrency(undefined)).toBe('INR');
    expect(defaultTripCurrency('USD', 'GBP')).toBe('GBP');
    expect(defaultTripCurrency('USD', 'JPY')).toBe('USD');
  });
});

describe('canEditTripCurrency', () => {
  it('is conservative', () => {
    expect(canEditTripCurrency({ backendSupportsChange: true, hasFinancialRecords: false })).toBe(true);
    expect(canEditTripCurrency({ backendSupportsChange: true, hasFinancialRecords: null })).toBe(false);
    expect(canEditTripCurrency({ backendSupportsChange: true, hasFinancialRecords: true })).toBe(false);
    expect(canEditTripCurrency({ backendSupportsChange: false, hasFinancialRecords: false })).toBe(false);
  });
});
