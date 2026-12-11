import {
  PackingItemInputSchema,
  applyTemplateRpcArgs,
  getPackingTemplate,
  isValidTripId,
  type PackingTemplateKey,
  type PersonalPackingRow,
  type SharedPackingRow,
  type TemplateItem,
} from '@tripmate/core';

/**
 * Packing lists (M9): a private list per person and one shared list per trip.
 * Who may do what is decided by the database (RPCs); this layer validates first, adds the version
 * the person started from, and turns the database's error tokens into plain sentences.
 */
interface PgError {
  code?: string | undefined;
  message?: string | undefined;
}
type Reply<T> = PromiseLike<{ data: T | null; error: PgError | null }>;
type Table = 'personal_packing_items' | 'shared_packing_items';

interface ListQuery<T> {
  eq(column: 'trip_id', value: string): { order(column: string, o: { ascending: boolean }): { order(column: string, o: { ascending: boolean }): Reply<T[]> } };
}
export interface PackingClient {
  from(table: Table): { select(columns: string): ListQuery<any> };
  rpc(fn: string, args: Record<string, unknown>): Reply<any>;
}

export type PackingScope = 'personal' | 'shared';
export type PackingErrorKind = 'unavailable' | 'archived' | 'missing' | 'conflict' | 'not_allowed' | 'invalid_assignee' | 'limit' | 'invalid' | 'auth' | 'network' | 'setup' | 'unknown';

export const PACKING_MESSAGES = {
  unavailable: "We couldn't open this trip. It may have been removed, or you may not be a member.",
  archived: 'This trip is archived, so its packing lists are read-only. Restore the trip to make changes.',
  missing: 'That item is no longer on the list. The list has been refreshed.',
  conflict: 'Someone else changed this item. The list has been refreshed, so please try again.',
  not_allowed: 'Only the person who added an item, or a trip admin, can delete it.',
  invalid_assignee: 'That person is no longer on the trip, so they cannot be given this item.',
  limit: 'This list is full (300 items). Remove something before adding more.',
  invalid: 'Some details are not allowed. Please check them and try again.',
  auth: 'Please sign in again to continue.',
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Packing lists aren't set up on the server yet. The database update for planning still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
} as const;

export class PackingError extends Error {
  constructor(public readonly kind: PackingErrorKind, message: string, public readonly fieldErrors?: Record<string, string>) {
    super(message);
    this.name = 'PackingError';
  }
}

export function toPackingError(error: PgError): PackingError {
  const code = error.code ?? '';
  const text = error.message ?? '';
  const make = (k: PackingErrorKind) => new PackingError(k, PACKING_MESSAGES[k]);
  if (text.includes('trip_not_found')) return make('unavailable');
  if (text.includes('trip_archived')) return make('archived');
  if (text.includes('version_conflict')) return make('conflict');
  if (text.includes('invalid_assignee')) return make('invalid_assignee');
  if (text.includes('not_allowed')) return make('not_allowed');
  if (text.includes('not_found')) return make('missing');
  if (text.includes('limit_reached')) return make('limit');
  if (text.includes('invalid_template') || text.includes('invalid_request')) return make('invalid');
  if (code === '28000' || text.includes('not_authenticated') || code === '42501') return make('auth');
  if (['PGRST202', '42883', '42P01', 'PGRST205'].includes(code)) return make('setup');
  if (code === '23514') return make('invalid');
  if (/failed to fetch|network request failed|load failed|networkerror/i.test(text)) return make('network');
  return make('unknown'); // raw database text is never shown
}

const fromThrown = (e: unknown) => (e instanceof PackingError ? e : toPackingError({ message: e instanceof Error ? e.message : '' }));
const checkTrip = (tripId: string) => {
  if (!isValidTripId(tripId)) throw new PackingError('unavailable', PACKING_MESSAGES.unavailable);
};

async function call<T>(client: PackingClient, fn: string, args: Record<string, unknown>): Promise<T> {
  try {
    const r = await client.rpc(fn, args);
    if (r.error) throw toPackingError(r.error);
    return r.data as T;
  } catch (e) {
    throw fromThrown(e);
  }
}

export const PERSONAL_COLUMNS = 'id, trip_id, user_id, name, quantity, category, packed, sort_order, template_key, created_at, updated_at';
export const SHARED_COLUMNS = 'id, trip_id, name, quantity, category, packed, assigned_member_id, sort_order, template_key, created_by, created_at, updated_at, version';

async function list<T>(client: PackingClient, table: Table, columns: string, tripId: string): Promise<T[]> {
  checkTrip(tripId);
  try {
    const r = await client.from(table).select(columns).eq('trip_id', tripId).order('sort_order', { ascending: true }).order('created_at', { ascending: true });
    if (r.error) throw toPackingError(r.error);
    return (r.data ?? []) as T[];
  } catch (e) {
    throw fromThrown(e);
  }
}
export const listPersonalPacking = (c: PackingClient, tripId: string) => list<PersonalPackingRow>(c, 'personal_packing_items', PERSONAL_COLUMNS, tripId);
export const listSharedPacking = (c: PackingClient, tripId: string) => list<SharedPackingRow>(c, 'shared_packing_items', SHARED_COLUMNS, tripId);

export interface ItemForm {
  name: string;
  /** Text as typed; blank = 1. */
  quantity: string;
  category: string;
}
export type ItemFormResult = { ok: true; data: { name: string; quantity: number; category: string | null } } | { ok: false; errors: Record<string, string> };

/** Checks the add/edit form with the shared rules. */
export function validateItemForm(form: ItemForm): ItemFormResult {
  const qText = form.quantity.trim();
  const qty = qText === '' ? null : Number(qText);
  if (qty !== null && (!Number.isInteger(qty) || qty < 1 || qty > 999)) return { ok: false, errors: { quantity: 'Use a whole number from 1 to 999' } };
  const r = PackingItemInputSchema.safeParse({ name: form.name, quantity: qty, category: form.category });
  if (r.success) return { ok: true, data: r.data };
  const errors: Record<string, string> = {};
  for (const i of r.error.issues) errors[String(i.path[0] ?? 'name')] ??= i.message;
  return { ok: false, errors };
}

export interface SaveItemVars {
  tripId: string;
  scope: PackingScope;
  /** Present when editing. */
  itemId?: string | undefined;
  /** Shared edits only: the version the person started from. */
  expectedVersion?: number | undefined;
  form: ItemForm;
  /** Shared only: an active member id, or null for unassigned. */
  assignedMemberId?: string | null | undefined;
}

export async function saveItem(client: PackingClient, vars: SaveItemVars): Promise<PersonalPackingRow | SharedPackingRow> {
  checkTrip(vars.tripId);
  const v = validateItemForm(vars.form);
  if (!v.ok) throw new PackingError('invalid', 'Please fix the highlighted fields.', v.errors);
  const base = { p_trip_id: vars.tripId, p_name: v.data.name, p_quantity: v.data.quantity, p_category: v.data.category };
  if (vars.scope === 'personal') {
    return vars.itemId
      ? call(client, 'update_personal_packing_item', { p_trip_id: vars.tripId, p_item_id: vars.itemId, p_name: base.p_name, p_quantity: base.p_quantity, p_category: base.p_category })
      : call(client, 'add_personal_packing_item', base);
  }
  const assignee = vars.assignedMemberId ?? null;
  if (vars.itemId) {
    if (typeof vars.expectedVersion !== 'number') throw new PackingError('unknown', PACKING_MESSAGES.unknown);
    return call(client, 'update_shared_packing_item', {
      p_trip_id: vars.tripId, p_item_id: vars.itemId, p_expected_version: vars.expectedVersion, p_name: base.p_name, p_quantity: base.p_quantity, p_category: base.p_category, p_assigned_member_id: assignee,
    });
  }
  return call(client, 'add_shared_packing_item', { ...base, p_assigned_member_id: assignee });
}

export function setPacked(client: PackingClient, v: { tripId: string; scope: PackingScope; itemId: string; packed: boolean }) {
  checkTrip(v.tripId);
  const fn = v.scope === 'personal' ? 'set_personal_packing_packed' : 'set_shared_packing_packed';
  return call<PersonalPackingRow | SharedPackingRow>(client, fn, { p_trip_id: v.tripId, p_item_id: v.itemId, p_packed: v.packed });
}

export function deleteItem(client: PackingClient, v: { tripId: string; scope: PackingScope; itemId: string }) {
  checkTrip(v.tripId);
  const fn = v.scope === 'personal' ? 'delete_personal_packing_item' : 'delete_shared_packing_item';
  return call<boolean>(client, fn, { p_trip_id: v.tripId, p_item_id: v.itemId });
}

export interface ApplyResult {
  /** Items the database inserted. */
  added: number;
  /** Chosen items that were already on the list (skipped, never duplicated). */
  alreadyThere: number;
}

/** Applies ONLY the chosen items of a starter template, only when the person confirmed. */
export async function applyStarterItems(client: PackingClient, v: { tripId: string; scope: PackingScope; templateKey: PackingTemplateKey; selectedKeys: readonly string[] }): Promise<ApplyResult> {
  checkTrip(v.tripId);
  const template = getPackingTemplate(v.templateKey);
  if (!template) throw new PackingError('invalid', PACKING_MESSAGES.invalid);
  const chosen = new Set(v.selectedKeys);
  const items = template.items.filter((i) => chosen.has(i.key));
  if (items.length === 0) throw new PackingError('invalid', 'Choose at least one item to add.');
  const args = applyTemplateRpcArgs(v.tripId, v.scope, { ...template, items });
  const inserted = await call<number>(client, 'apply_packing_template', args);
  const added = typeof inserted === 'number' ? inserted : 0;
  return { added, alreadyThere: Math.max(0, items.length - added) };
}

/** "Added 6 items. 2 were already on your list." */
export function applyNotice(r: ApplyResult): string {
  const added = r.added === 0 ? 'Nothing new to add' : `Added ${r.added} ${r.added === 1 ? 'item' : 'items'}`;
  const there = r.alreadyThere > 0 ? ` ${r.alreadyThere} ${r.alreadyThere === 1 ? 'was' : 'were'} already on the list.` : '';
  return r.added === 0 ? `${added}.${there || ' Everything chosen was already on the list.'}` : `${added}.${there}`;
}

export type { TemplateItem };
