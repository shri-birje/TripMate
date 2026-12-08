/**
 * One layout decision for a whole list of balance cards, so every card in the list looks the same.
 *
 * Side by side = identity (avatar, name, tags) on the left, status and amount on the right, never wrapping.
 * Stacked = identity on one line, status and amount on the line below. The choice depends only on the viewport,
 * the user's font scale and the LONGEST amount in the list, never on one card's own amount.
 */
export interface BalanceLayoutInput {
  /** Width of the card list in px (window width minus page and card padding is passed by the caller). */
  availableWidth: number;
  /** The user's font scale (1 = default). */
  fontScale: number;
  /** The formatted amounts shown in the list, for example "₹1,466.88". */
  amounts: readonly string[];
}

/** Space the identity block (avatar 40 + gap + a readable name) needs at 1x font scale. */
const IDENTITY_MIN_PX = 150;
/** Average width of one glyph of the 18px bold amount at 1x font scale. */
const AMOUNT_GLYPH_PX = 11;
const AMOUNT_PADDING_PX = 12;

export function balanceLayout({ availableWidth, fontScale, amounts }: BalanceLayoutInput): 'side' | 'stacked' {
  const scale = Math.max(1, fontScale);
  const longest = amounts.reduce((m, a) => Math.max(m, a.length), 0);
  const amountPx = (longest * AMOUNT_GLYPH_PX + AMOUNT_PADDING_PX) * scale;
  const identityPx = IDENTITY_MIN_PX * scale;
  return amountPx + identityPx <= availableWidth ? 'side' : 'stacked';
}
