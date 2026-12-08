/**
 * THE CURRENCY CATALOGUE. Only currencies the whole stack truly supports are listed here.
 *
 * "Supported" means: the money engine (money.ts, formatMoney) stores every amount as an integer count of
 * 1/100 of the main unit, so ONLY currencies whose ISO 4217 minor unit is 2 decimals are safe. Zero-decimal
 * currencies (JPY, VND, KRW) and three-decimal ones (KWD, BHD, OMR) are deliberately absent: they need
 * per-currency minor-unit handling first (see docs/CURRENCY_PROPOSAL.md). The database only checks that a code
 * is three capital letters, so adding a 2-decimal currency here needs no migration.
 */
export interface CurrencyInfo {
  code: string;
  name: string;
  symbol: string;
  /** Decimal places = log10(minor units per main unit). The engine supports 2 only. */
  decimals: 2;
}

export const CURRENCIES = [
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', decimals: 2 },
  { code: 'USD', name: 'US Dollar', symbol: '$', decimals: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2 },
  { code: 'GBP', name: 'British Pound', symbol: '£', decimals: 2 },
  { code: 'AED', name: 'UAE Dirham', symbol: 'د.إ', decimals: 2 },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimals: 2 },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimals: 2 },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimals: 2 },
  { code: 'NZD', name: 'New Zealand Dollar', symbol: 'NZ$', decimals: 2 },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', decimals: 2 },
  { code: 'CHF', name: 'Swiss Franc', symbol: 'CHF', decimals: 2 },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM', decimals: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', decimals: 2 },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥', decimals: 2 },
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$', decimals: 2 },
  { code: 'SAR', name: 'Saudi Riyal', symbol: 'SR', decimals: 2 },
  { code: 'QAR', name: 'Qatari Riyal', symbol: 'QR', decimals: 2 },
  { code: 'NPR', name: 'Nepalese Rupee', symbol: 'Rs', decimals: 2 },
  { code: 'LKR', name: 'Sri Lankan Rupee', symbol: 'Rs', decimals: 2 },
  { code: 'BDT', name: 'Bangladeshi Taka', symbol: '৳', decimals: 2 },
  { code: 'SEK', name: 'Swedish Krona', symbol: 'kr', decimals: 2 },
  { code: 'NOK', name: 'Norwegian Krone', symbol: 'kr', decimals: 2 },
  { code: 'DKK', name: 'Danish Krone', symbol: 'kr', decimals: 2 },
  { code: 'ZAR', name: 'South African Rand', symbol: 'R', decimals: 2 },
  { code: 'TRY', name: 'Turkish Lira', symbol: '₺', decimals: 2 },
  { code: 'MXN', name: 'Mexican Peso', symbol: 'Mex$', decimals: 2 },
  { code: 'BRL', name: 'Brazilian Real', symbol: 'R$', decimals: 2 },
] as const satisfies readonly CurrencyInfo[];

export const SUPPORTED_CURRENCIES = CURRENCIES.map((c) => c.code) as unknown as readonly [CurrencyCode, ...CurrencyCode[]];
export type CurrencyCode = (typeof CURRENCIES)[number]['code'];
export const DEFAULT_CURRENCY: CurrencyCode = 'INR';

/** Wanted by travellers but NOT offered: not 2-decimal currencies, so the engine would misread amounts. */
export const BLOCKED_CURRENCIES = ['JPY', 'VND', 'KRW'] as const;

export function isSupportedCurrency(code: unknown): code is CurrencyCode {
  return typeof code === 'string' && CURRENCIES.some((c) => c.code === code);
}

export function currencyInfo(code: string): CurrencyInfo | null {
  return CURRENCIES.find((c) => c.code === code) ?? null;
}

/** "INR — Indian Rupee (₹)" */
export function currencyLabel(c: CurrencyInfo): string {
  return `${c.code} — ${c.name} (${c.symbol})`;
}

/** The symbol to show beside a budget field; the code itself if the currency is not in the catalogue. */
export function currencySymbol(code: string): string {
  return currencyInfo(code)?.symbol ?? code;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Search by name, code or symbol (case/accents ignored; "pound", "gbp", "£" all find GBP). Ordering: the default
 * currency first, then code-prefix matches, then the rest in catalogue order. A blank query lists everything.
 */
export function searchCurrencies(query: string, defaultCode?: string): CurrencyInfo[] {
  const q = fold(query);
  const raw = query.trim();
  const hits = CURRENCIES.filter(
    (c) => q === '' || fold(c.code).includes(q) || fold(c.name).includes(q) || (raw !== '' && c.symbol.toLowerCase().includes(raw.toLowerCase())),
  );
  const rank = (c: CurrencyInfo) => (c.code === defaultCode ? 0 : q !== '' && fold(c.code).startsWith(q) ? 1 : 2);
  return [...hits].sort((a, b) => rank(a) - rank(b)); // stable: catalogue order within a rank
}

/**
 * The currency a NEW trip starts with: the profile's preference when it is a supported one, otherwise INR.
 * A choice made on the form wins over both. Pure: it never changes the profile.
 */
export function defaultTripCurrency(profilePreference: string | null | undefined, formChoice?: string | null): CurrencyCode {
  if (isSupportedCurrency(formChoice)) return formChoice;
  return isSupportedCurrency(profilePreference) ? profilePreference : DEFAULT_CURRENCY;
}

/** Until the backend allows it (see docs/CURRENCY_PROPOSAL.md) update_trip cannot change a currency and a table trigger refuses it. */
export const CURRENCY_CHANGE_SUPPORTED_BY_BACKEND = false;
export const CURRENCY_LOCKED_MESSAGE = 'Trip currency is set when the trip is created.';

/** Whether the edit form may offer the currency picker. Conservative: unknown records means locked. */
export function canEditTripCurrency(input: { backendSupportsChange: boolean; hasFinancialRecords: boolean | null }): boolean {
  return input.backendSupportsChange && input.hasFinancialRecords === false;
}
