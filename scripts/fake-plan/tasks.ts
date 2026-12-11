import type { PlanFakeContext, PlanFakeHandler } from './types';

/**
 * Fake Supabase handlers for the tasks feature (browser checks only).
 * State lives in ctx.backend.plan.tasks = { rows: Row[], failReads?: boolean, slowMs?: number, log: {fn,args}[], seq: number }.
 * Mimics: members only, archived refuses writes, assignee must be active, stale version -> version_conflict, delete creator/admin only.
 */
export interface FakeTasksState { rows: Record<string, any>[]; failReads?: boolean; slowMs?: number; log: { fn: string; args: any }[]; seq: number }

export function tasksState(ctx: PlanFakeContext): FakeTasksState {
  const plan = (ctx.backend.plan ??= {});
  return (plan.tasks ??= { rows: [], log: [], seq: 0 });
}

const ok = (data: unknown) => ({ status: 200, data });
const err = (message: string) => ({ status: 400, data: { code: 'P0001', message, details: null, hint: null } });
const RPCS = ['add_task', 'update_task', 'set_task_completed', 'delete_task'];

export const tasksFake: PlanFakeHandler = async (ctx, url, method, body) => {
  const path = url.pathname;
  const isRead = method === 'GET' && path === '/rest/v1/trip_tasks';
  const rpc = path.startsWith('/rest/v1/rpc/') ? path.slice('/rest/v1/rpc/'.length) : '';
  if (!isRead && !RPCS.includes(rpc)) return null;
  const s = tasksState(ctx);
  if (s.slowMs) await new Promise((r) => setTimeout(r, s.slowMs));
  const members = (t: Record<string, any>) => (t._members ?? []) as Record<string, any>[];

  if (isRead) {
    if (s.failReads) return { status: 500, data: { code: 'XX000', message: 'boom' } };
    const tripId = (url.searchParams.get('trip_id') ?? '').replace('eq.', '');
    const trip = ctx.backend.trips.find((t) => t.id === tripId);
    if (!trip || !members(trip).some((m) => m.user_id === ctx.userId && m.status === 'active')) return ok([]);
    return ok(s.rows.filter((r) => r.trip_id === tripId));
  }

  s.log.push({ fn: rpc, args: body });
  const trip = ctx.backend.trips.find((t) => t.id === body?.p_trip_id);
  const member = trip && members(trip).find((m) => m.user_id === ctx.userId && m.status === 'active');
  if (!trip || !member) return err('trip_not_found');
  if (trip.status === 'archived') return err('trip_archived');
  const now = new Date().toISOString();
  const assigneeOk = (mid: string | null, current: string | null = null) => !mid || mid === current || members(trip).some((m) => m.id === mid && m.status === 'active');

  if (rpc === 'add_task') {
    if (!assigneeOk(body.p_assigned_member_id ?? null)) return err('invalid_assignee');
    const row = {
      id: `00000000-0000-4000-8000-${String(910000 + ++s.seq).padStart(12, '0')}`, trip_id: trip.id, title: body.p_title, description: body.p_description ?? null,
      assigned_member_id: body.p_assigned_member_id ?? null, due_date: body.p_due_date ?? null, completed: false, completed_at: null, created_by: ctx.userId,
      created_at: now, updated_by: null, updated_at: now, version: 1,
    };
    s.rows.push(row);
    return ok(row);
  }
  const row = s.rows.find((r) => r.id === body.p_task_id && r.trip_id === trip.id);
  if (!row) return err('not_found');
  if (rpc === 'update_task') {
    if (body.p_expected_version !== row.version) return err('version_conflict');
    if (!assigneeOk(body.p_assigned_member_id ?? null, row.assigned_member_id)) return err('invalid_assignee');
    Object.assign(row, { title: body.p_title, description: body.p_description ?? null, assigned_member_id: body.p_assigned_member_id ?? null, due_date: body.p_due_date ?? null, updated_by: ctx.userId, updated_at: now, version: row.version + 1 });
    return ok(row);
  }
  if (rpc === 'set_task_completed') {
    Object.assign(row, { completed: !!body.p_completed, completed_at: body.p_completed ? now : null, updated_by: ctx.userId, updated_at: now, version: row.version + 1 });
    return ok(row);
  }
  if (row.created_by !== ctx.userId && member.role !== 'admin') return err('not_allowed');
  s.rows.splice(s.rows.indexOf(row), 1);
  return ok(true);
};
