import { z } from 'zod';

/** Packing rules (M9). Mirrors personal_packing_items / shared_packing_items. */
export const PACKING_LIMITS = { name: 80, category: 40, maxQuantity: 999, perList: 300 } as const;

export const PackingItemInputSchema = z.object({
  name: z.string().trim().min(1, 'Add an item name').max(PACKING_LIMITS.name, `Keep it under ${PACKING_LIMITS.name + 1} characters`),
  quantity: z.number().int().min(1).max(PACKING_LIMITS.maxQuantity).nullish().transform((v) => v ?? 1),
  category: z.string().trim().max(PACKING_LIMITS.category).nullish().transform((v) => (v ? v : null)),
});
export type PackingItemInput = z.output<typeof PackingItemInputSchema>;

export interface PersonalPackingRow {
  id: string; trip_id: string; user_id: string; name: string; quantity: number; category: string | null; packed: boolean;
  sort_order: number; template_key: string | null; created_at: string; updated_at: string;
}
export interface SharedPackingRow {
  id: string; trip_id: string; name: string; quantity: number; category: string | null; packed: boolean; assigned_member_id: string | null;
  sort_order: number; template_key: string | null; created_by: string; created_at: string; updated_at: string; version: number;
}

export function packingProgress(items: readonly { packed: boolean }[]) {
  const total = items.length;
  const packed = items.filter((i) => i.packed).length;
  return { total, packed, remaining: total - packed, percent: total === 0 ? 0 : Math.floor((packed * 100) / total) };
}

/** Groups by category (blank = "Other", listed last), keeping each group's items in list order. */
export function groupByCategory<T extends { category: string | null }>(items: readonly T[]): { category: string; items: T[] }[] {
  const map = new Map<string, T[]>();
  for (const i of items) { const k = i.category?.trim() || 'Other'; map.set(k, [...(map.get(k) ?? []), i]); }
  return [...map.entries()].sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b))).map(([category, list]) => ({ category, items: list }));
}

export type PackingTemplateKey = 'general' | 'beach' | 'trekking' | 'international';
export interface TemplateItem { key: string; name: string; quantity: number; category: string }
export interface PackingTemplate { key: PackingTemplateKey; label: string; items: readonly TemplateItem[] }

const mk = (t: PackingTemplateKey, rows: [string, string, string, number?][]): TemplateItem[] =>
  rows.map(([slug, name, category, quantity]) => ({ key: `${t}.${slug}`, name, category, quantity: quantity ?? 1 }));

export const PACKING_TEMPLATES: readonly PackingTemplate[] = [
  { key: 'general', label: 'General travel', items: mk('general', [
    ['id_card', 'ID card', 'Documents'], ['tickets', 'Tickets and bookings', 'Documents'], ['wallet', 'Wallet and cash', 'Documents'],
    ['phone_charger', 'Phone and charger', 'Electronics'], ['power_bank', 'Power bank', 'Electronics'], ['clothes', 'Clothes', 'Clothing', 3],
    ['underwear', 'Underwear and socks', 'Clothing', 3], ['toothbrush', 'Toothbrush and toothpaste', 'Toiletries'], ['medicines', 'Personal medicines', 'Health'],
    ['water_bottle', 'Water bottle', 'Essentials']]) },
  { key: 'beach', label: 'Beach trip', items: mk('beach', [
    ['swimwear', 'Swimwear', 'Clothing', 2], ['sunscreen', 'Sunscreen', 'Toiletries'], ['sunglasses', 'Sunglasses', 'Accessories'], ['hat', 'Hat or cap', 'Accessories'],
    ['flip_flops', 'Flip-flops', 'Footwear'], ['beach_towel', 'Beach towel', 'Essentials'], ['dry_bag', 'Waterproof pouch', 'Essentials'], ['after_sun', 'After-sun lotion', 'Toiletries']]) },
  { key: 'trekking', label: 'Trekking', items: mk('trekking', [
    ['boots', 'Trekking shoes', 'Footwear'], ['backpack', 'Backpack', 'Gear'], ['rain_jacket', 'Rain jacket', 'Clothing'], ['warm_layer', 'Warm layer', 'Clothing'],
    ['torch', 'Torch or headlamp', 'Gear'], ['first_aid', 'First-aid kit', 'Health'], ['snacks', 'Energy snacks', 'Food'], ['trekking_poles', 'Trekking poles', 'Gear', 2]]) },
  { key: 'international', label: 'International travel', items: mk('international', [
    ['passport', 'Passport', 'Documents'], ['visa', 'Visa or e-visa', 'Documents'], ['insurance', 'Travel insurance papers', 'Documents'], ['forex', 'Foreign currency or card', 'Documents'],
    ['adapter', 'Plug adapter', 'Electronics'], ['sim', 'Roaming plan or local SIM', 'Electronics'], ['copies', 'Copies of documents', 'Documents'], ['prescriptions', 'Prescriptions', 'Health']]) },
];

export function getPackingTemplate(key: string): PackingTemplate | null {
  return PACKING_TEMPLATES.find((t) => t.key === key) ?? null;
}
/** Arguments for apply_packing_template. */
export function applyTemplateRpcArgs(tripId: string, scope: 'personal' | 'shared', template: PackingTemplate) {
  return { p_trip_id: tripId, p_scope: scope, p_template_key: template.key, p_items: template.items.map((i) => ({ ...i })) };
}
/** Template items NOT yet in the list (matched by stable key) - what applying would add. */
export function missingTemplateItems(template: PackingTemplate, existing: readonly { template_key: string | null }[]): TemplateItem[] {
  const have = new Set(existing.map((e) => e.template_key).filter((k): k is string => !!k));
  return template.items.filter((i) => !have.has(i.key));
}
