import { describe, expect, it } from 'vitest';
import { PACKING_TEMPLATES } from '@tripmate/core';
import { PackingError, applyNotice, applyStarterItems, deleteItem, listPersonalPacking, listSharedPacking, saveItem, setPacked, toPackingError, validateItemForm, type PackingClient } from './packingService';

const TRIP = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const ITEM = '4f2504e0-4f89-11d3-9a0c-0305e82c3302';
const MEMBER = '5f2504e0-4f89-11d3-9a0c-0305e82c3303';

function fake(reply: { data?: unknown; error?: { code?: string; message?: string } | null } = { data: {} }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const client: PackingClient = {
    from: (table) => ({
      select: () => ({ eq: (_c, v) => ({ order: (c1) => ({ order: (c2) => { reads.push(`${table}:${v}:${c1}:${c2}`); return Promise.resolve({ data: (reply.data as any[]) ?? [], error: reply.error ?? null }); } }) }) }),
    }),
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply.data ?? null, error: reply.error ?? null }); },
  };
  return { client, calls, reads };
}
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as PackingError; } throw new Error('expected failure'); };

describe('error mapping', () => {
  it.each([
    ['trip_not_found', 'unavailable'], ['trip_archived', 'archived'], ['version_conflict', 'conflict'], ['not_allowed', 'not_allowed'],
    ['not_found', 'missing'], ['invalid_assignee', 'invalid_assignee'], ['limit_reached', 'limit'], ['invalid_template', 'invalid'], ['not_authenticated', 'auth'],
  ])('%s -> %s', (token, kind) => {
    expect(toPackingError({ message: token }).kind).toBe(kind);
  });
  it('maps constraint violations, network failures and anything else without leaking raw text', () => {
    expect(toPackingError({ code: '23514', message: 'shared_packing_items_name_length' }).kind).toBe('invalid');
    expect(toPackingError({ message: 'Failed to fetch' }).kind).toBe('network');
    const e = toPackingError({ message: 'relation secret_table broke' });
    expect(e.kind).toBe('unknown');
    expect(e.message).not.toContain('secret_table');
  });
});

describe('validateItemForm', () => {
  it('cleans values and defaults the quantity', () => {
    expect(validateItemForm({ name: '  Charger ', quantity: '', category: ' ' })).toEqual({ ok: true, data: { name: 'Charger', quantity: 1, category: null } });
    expect(validateItemForm({ name: 'Socks', quantity: '3', category: 'Clothing' })).toEqual({ ok: true, data: { name: 'Socks', quantity: 3, category: 'Clothing' } });
  });
  it('rejects blank names and bad quantities', () => {
    expect(validateItemForm({ name: ' ', quantity: '', category: '' })).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
    expect(validateItemForm({ name: 'x', quantity: '0', category: '' })).toMatchObject({ ok: false, errors: { quantity: expect.any(String) } });
    expect(validateItemForm({ name: 'x', quantity: '1.5', category: '' }).ok).toBe(false);
    expect(validateItemForm({ name: 'x', quantity: '1000', category: '' }).ok).toBe(false);
  });
});

describe('reads', () => {
  it('orders by sort_order then created_at for each list', async () => {
    const f = fake({ data: [] });
    await listPersonalPacking(f.client, TRIP);
    await listSharedPacking(f.client, TRIP);
    expect(f.reads).toEqual([`personal_packing_items:${TRIP}:sort_order:created_at`, `shared_packing_items:${TRIP}:sort_order:created_at`]);
  });
  it('refuses a malformed trip id before calling the server', async () => {
    const f = fake();
    expect((await fail(listSharedPacking(f.client, 'nope'))).kind).toBe('unavailable');
    expect(f.reads).toEqual([]);
  });
});

describe('writes', () => {
  it('adds a personal item with named arguments only', async () => {
    const f = fake();
    await saveItem(f.client, { tripId: TRIP, scope: 'personal', form: { name: ' Hat ', quantity: '2', category: 'Clothing' } });
    expect(f.calls).toEqual([{ fn: 'add_personal_packing_item', args: { p_trip_id: TRIP, p_name: 'Hat', p_quantity: 2, p_category: 'Clothing' } }]);
  });
  it('edits a personal item (no version) and a shared item (with the expected version and assignee)', async () => {
    const f = fake();
    await saveItem(f.client, { tripId: TRIP, scope: 'personal', itemId: ITEM, form: { name: 'Hat', quantity: '', category: '' } });
    await saveItem(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM, expectedVersion: 4, assignedMemberId: MEMBER, form: { name: 'Tent', quantity: '1', category: '' } });
    await saveItem(f.client, { tripId: TRIP, scope: 'shared', form: { name: 'Stove', quantity: '1', category: '' } });
    expect(f.calls.map((c) => c.fn)).toEqual(['update_personal_packing_item', 'update_shared_packing_item', 'add_shared_packing_item']);
    expect(f.calls[0]!.args).not.toHaveProperty('p_expected_version');
    expect(f.calls[1]!.args).toMatchObject({ p_expected_version: 4, p_assigned_member_id: MEMBER });
    expect(f.calls[2]!.args).toMatchObject({ p_assigned_member_id: null });
  });
  it('does not call the server for invalid input or a shared edit without a version', async () => {
    const f = fake();
    expect((await fail(saveItem(f.client, { tripId: TRIP, scope: 'shared', form: { name: '', quantity: '', category: '' } }))).fieldErrors?.name).toBeTruthy();
    expect((await fail(saveItem(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM, form: { name: 'a', quantity: '', category: '' } }))).kind).toBe('unknown');
    expect(f.calls).toEqual([]);
  });
  it('surfaces a stale version as a conflict', async () => {
    const f = fake({ error: { message: 'version_conflict' } });
    expect((await fail(saveItem(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM, expectedVersion: 1, form: { name: 'a', quantity: '', category: '' } }))).kind).toBe('conflict');
  });
  it('toggles packed and deletes through the scope-specific functions', async () => {
    const f = fake({ data: true });
    await setPacked(f.client, { tripId: TRIP, scope: 'personal', itemId: ITEM, packed: true });
    await setPacked(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM, packed: false });
    await deleteItem(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM });
    expect(f.calls.map((c) => c.fn)).toEqual(['set_personal_packing_packed', 'set_shared_packing_packed', 'delete_shared_packing_item']);
  });
  it('reports a delete refused to a non-creator in plain words', async () => {
    const f = fake({ error: { message: 'not_allowed' } });
    expect((await fail(deleteItem(f.client, { tripId: TRIP, scope: 'shared', itemId: ITEM }))).message).toMatch(/creator|added an item|admin/);
  });
});

describe('applyStarterItems', () => {
  const beach = PACKING_TEMPLATES.find((t) => t.key === 'beach')!;
  it('sends only the chosen items and reports added vs already there', async () => {
    const f = fake({ data: 2 });
    const chosen = beach.items.slice(0, 3).map((i) => i.key);
    const r = await applyStarterItems(f.client, { tripId: TRIP, scope: 'personal', templateKey: 'beach', selectedKeys: chosen });
    expect(r).toEqual({ added: 2, alreadyThere: 1 });
    const args = f.calls[0]!.args as { p_items: { key: string }[]; p_scope: string; p_template_key: string };
    expect(args.p_items.map((i) => i.key)).toEqual(chosen);
    expect(args.p_scope).toBe('personal');
    expect(args.p_template_key).toBe('beach');
  });
  it('refuses an empty selection and an unknown template without calling the server', async () => {
    const f = fake();
    expect((await fail(applyStarterItems(f.client, { tripId: TRIP, scope: 'shared', templateKey: 'beach', selectedKeys: [] }))).kind).toBe('invalid');
    expect((await fail(applyStarterItems(f.client, { tripId: TRIP, scope: 'shared', templateKey: 'nope' as never, selectedKeys: ['x'] }))).kind).toBe('invalid');
    expect(f.calls).toEqual([]);
  });
  it('words the outcome', () => {
    expect(applyNotice({ added: 6, alreadyThere: 0 })).toBe('Added 6 items.');
    expect(applyNotice({ added: 1, alreadyThere: 2 })).toBe('Added 1 item. 2 were already on the list.');
    expect(applyNotice({ added: 0, alreadyThere: 3 })).toContain('already on the list');
  });
});
