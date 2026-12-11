import type { PlanFakeContext, PlanFakeHandler } from './types';

/**
 * Fake Supabase handlers for the packing feature (browser checks only).
 * State lives in ctx.backend.plan.packing = { personal: Row[], shared: Row[], failReads?: boolean, slowMs?: number, log: {fn,args}[] }.
 * It mimics the database rules the screens rely on: personal rows are only returned to their owner, applying a template skips keys
 * that already exist, shared delete is creator/admin only, archived trips refuse writes, assignees must be active members.
 */
export interface FakePackingState { personal: Record<string, any>[]; shared: Record<string, any>[]; failReads?: boolean; slowMs?: number; log: { fn: string; args: any }[]; seq: number }

export function packingState(ctx: PlanFakeContext): FakePackingState {
  const plan = (ctx.backend.plan ??= {});
  return (plan.packing ??= { personal: [], shared: [], log: [], seq: 0 });
}

const ok = (data: unknown) => ({ status: 200, data });
const err = (message: string, code = 'P0001') => ({ status: 400, data: { code, message, details: null, hint: null } });

function tripOf(ctx: PlanFakeContext, id: string) {
  return ctx.backend.trips.find((t) => t.id === id);
}
function me(ctx: PlanFakeContext, trip: Record<string, any>) {
  return ((trip._members ?? []) as Record<string, any>[]).find((m) => m.user_id === ctx.userId && m.status === 'active');
}

const id = (s: FakePackingState) => `00000000-0000-4000-8000-${String(900000 + ++s.seq).padStart(12, '0')}`;
const now = () => new Date().toISOString();

export const packingFake: PlanFakeHandler = async (ctx, url, method, body) => {
  const path = url.pathname;
  const isRead = method === 'GET' && (path === '/rest/v1/personal_packing_items' || path === '/rest/v1/shared_packing_items');
  const rpc = path.startsWith('/rest/v1/rpc/') ? path.slice('/rest/v1/rpc/'.length) : '';
  const RPCS = ['add_personal_packing_item', 'update_personal_packing_item', 'set_personal_packing_packed', 'delete_personal_packing_item', 'add_shared_packing_item', 'update_shared_packing_item', 'set_shared_packing_packed', 'delete_shared_packing_item', 'apply_packing_template'];
  if (!isRead && !RPCS.includes(rpc)) return null;
  const s = packingState(ctx);
  if (s.slowMs) await new Promise((r) => setTimeout(r, s.slowMs));

  if (isRead) {
    if (s.failReads) return { status: 500, data: { code: 'XX000', message: 'boom' } };
    const tripId = (url.searchParams.get('trip_id') ?? '').replace('eq.', '');
    const trip = tripOf(ctx, tripId);
    if (!trip || !me(ctx, trip)) return ok([]);
    const personal = path.endsWith('personal_packing_items');
    const rows = (personal ? s.personal.filter((r) => r.user_id === ctx.userId) : s.shared).filter((r) => r.trip_id === tripId);
    return ok([...rows].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at)));
  }

  s.log.push({ fn: rpc, args: body });
  const tripId = body?.p_trip_id as string;
  const trip = tripOf(ctx, tripId);
  const member = trip && me(ctx, trip);
  if (!trip || !member) return err('trip_not_found');
  if (trip.status === 'archived') return err('trip_archived');
  const scopeOf = (fn: string) => (fn.includes('personal') ? 'personal' : 'shared');
  const list = (scope: string) => (scope === 'personal' ? s.personal : s.shared);
  const checkAssignee = (mid: string | null) => {
    if (!mid) return true;
    return ((trip._members ?? []) as Record<string, any>[]).some((m) => m.id === mid && m.status === 'active');
  };

  if (rpc === 'apply_packing_template') {
    const scope = body.p_scope as string;
    const rows = list(scope).filter((r) => r.trip_id === tripId && (scope === 'shared' || r.user_id === ctx.userId));
    let added = 0;
    for (const it of body.p_items as { key: string; name: string; quantity: number; category: string }[]) {
      if (rows.some((r) => r.template_key === it.key) || list(scope).some((r) => r.trip_id === tripId && r.template_key === it.key && (scope === 'shared' || r.user_id === ctx.userId))) continue;
      const base = { id: id(s), trip_id: tripId, name: it.name, quantity: it.quantity, category: it.category, packed: false, sort_order: list(scope).length + 1, template_key: it.key, created_at: now(), updated_at: now() };
      list(scope).push(scope === 'personal' ? { ...base, user_id: ctx.userId } : { ...base, assigned_member_id: null, created_by: ctx.userId, version: 1 });
      added++;
    }
    return ok(added);
  }

  const scope = scopeOf(rpc);
  if (rpc.startsWith('add_')) {
    const base = { id: id(s), trip_id: tripId, name: body.p_name, quantity: body.p_quantity ?? 1, category: body.p_category ?? null, packed: false, sort_order: list(scope).length + 1, template_key: null, created_at: now(), updated_at: now() };
    if (scope === 'shared' && !checkAssignee(body.p_assigned_member_id ?? null)) return err('invalid_assignee');
    const row = scope === 'personal' ? { ...base, user_id: ctx.userId } : { ...base, assigned_member_id: body.p_assigned_member_id ?? null, created_by: ctx.userId, version: 1 };
    list(scope).push(row);
    return ok(row);
  }
  const row = list(scope).find((r) => r.id === body.p_item_id && r.trip_id === tripId && (scope === 'shared' || r.user_id === ctx.userId));
  if (!row) return err('not_found');
  if (rpc.startsWith('update_')) {
    if (scope === 'shared') {
      if (body.p_expected_version !== row.version) return err('version_conflict');
      if (body.p_assigned_member_id !== row.assigned_member_id && !checkAssignee(body.p_assigned_member_id ?? null)) return err('invalid_assignee');
      row.assigned_member_id = body.p_assigned_member_id ?? null;
      row.version++;
    }
    Object.assign(row, { name: body.p_name, quantity: body.p_quantity ?? 1, category: body.p_category ?? null, updated_at: now() });
    return ok(row);
  }
  if (rpc.startsWith('set_')) {
    row.packed = !!body.p_packed;
    row.updated_at = now();
    return ok(row);
  }
  // delete
  if (scope === 'shared' && row.created_by !== ctx.userId && member.role !== 'admin') return err('not_allowed');
  const arr = list(scope);
  arr.splice(arr.indexOf(row), 1);
  return ok(true);
};
