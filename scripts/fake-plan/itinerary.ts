import type { PlanFakeHandler } from './types';

/**
 * Fake Supabase handlers for the itinerary feature and the Plan summary (browser checks only).
 * State lives in ctx.backend.plan.itinerary = { rows: ActivityRow[], failWith?: string (a DB token to answer every write with), delayMs?: number, log: string[] }.
 * Summary extras for the other features can be injected with ctx.backend.plan.summaryExtra (merged over the zeros).
 * Mirrors the contract in docs/M9_PLANNING.md: membership (trip_not_found), archived (trip_archived), version_conflict, not_allowed for delete by a
 * non-creator non-admin, reorder_mismatch.
 */
let seq = 0;
const err = (message: string, details: string | null = null) => ({ status: 400, data: { code: 'P0001', message, details, hint: null } });
const ok = (data: unknown) => ({ status: 200, data });

export const itineraryFake: PlanFakeHandler = async (ctx, url, method, body) => {
  const isRpc = url.pathname.startsWith('/rest/v1/rpc/');
  const fn = isRpc ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
  const isTable = url.pathname === '/rest/v1/trip_activities';
  const mine = ['add_activity', 'update_activity', 'delete_activity', 'set_activity_completed', 'reorder_activities', 'get_trip_plan_summary'];
  if (!(isTable && method === 'GET') && !(isRpc && method === 'POST' && mine.includes(fn))) return null;

  const plan = (ctx.backend.plan ??= {});
  const st = (plan.itinerary ??= { rows: [], log: [] }) as { rows: Record<string, any>[]; failWith?: string; delayMs?: number; log: string[] };
  if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
  const tripId: string = isTable ? (url.searchParams.get('trip_id') ?? '').replace(/^eq\./, '') : body?.p_trip_id;
  const trip = ctx.backend.trips.find((t) => t.id === tripId && !t._hidden);
  const me = (trip?._members ?? []).find((m: any) => m.user_id === ctx.userId && m.status === 'active');
  if (!trip || !me) return err('trip_not_found');
  if (isTable) return ok(st.rows.filter((r) => r.trip_id === tripId).sort((a, b) => a.activity_date.localeCompare(b.activity_date) || a.sort_order - b.sort_order));
  st.log.push(fn);
  const today = new Date().toISOString().slice(0, 10);
  if (fn === 'get_trip_plan_summary') {
    const rows = st.rows.filter((r) => r.trip_id === tripId);
    return ok({
      activities: { total: rows.length, completed: rows.filter((r) => r.completed).length, estimated_total_minor: rows.reduce((n, r) => n + (r.estimated_cost_minor ?? 0), 0) },
      personal_packing: { total: 0, packed: 0 }, shared_packing: { total: 0, packed: 0 },
      tasks: { open: 0, overdue: 0, assigned_to_me: 0, completed: 0 }, polls: { open: 0, closed: 0, awaiting_my_vote: 0 },
      ...(plan.summaryExtra ?? {}), _today: body?.p_today ?? today,
    });
  }
  if (st.failWith) return err(st.failWith);
  if (trip.status === 'archived') return err('trip_archived');
  const dayRows = (date: string) => st.rows.filter((r) => r.trip_id === tripId && r.activity_date === date).sort((a, b) => a.sort_order - b.sort_order);
  const touch = (r: Record<string, any>) => { r.updated_at = new Date().toISOString(); r.version += 1; };
  const fields = (b: any) => ({ title: b.p_title, activity_date: b.p_activity_date, start_time: b.p_start_time ? `${b.p_start_time}:00` : null, end_time: b.p_end_time ? `${b.p_end_time}:00` : null,
    location: b.p_location ?? null, address: b.p_address ?? null, lat: b.p_lat ?? null, lng: b.p_lng ?? null, notes: b.p_notes ?? null, estimated_cost_minor: b.p_estimated_cost_minor ?? null });
  const nextOrder = (date: string) => Math.max(0, ...dayRows(date).map((r) => r.sort_order)) + 1;

  if (fn === 'add_activity') {
    if ((body.p_title ?? '').trim() === '') return { status: 400, data: { code: '23514', message: 'new row violates check constraint "trip_activities_title_length"' } };
    const row = { id: `00000000-0000-4000-8000-${String(70000 + ++seq).padStart(12, '0')}`, trip_id: tripId, ...fields(body), completed: false, sort_order: nextOrder(body.p_activity_date),
      created_by: ctx.userId, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), version: 1 };
    st.rows.push(row);
    return ok(row);
  }
  const row = st.rows.find((r) => r.id === body.p_activity_id && r.trip_id === tripId);
  if (fn === 'reorder_activities') {
    const have = dayRows(body.p_activity_date).map((r) => r.id).sort();
    const want = [...(body.p_ordered_ids ?? [])].sort();
    if (have.length !== want.length || have.some((id, i) => id !== want[i])) return err('reorder_mismatch');
    (body.p_ordered_ids as string[]).forEach((id, i) => { const r = st.rows.find((x) => x.id === id)!; r.sort_order = i + 1; touch(r); });
    return ok(dayRows(body.p_activity_date));
  }
  if (!row) return err('not_found');
  if (fn === 'update_activity') {
    if (row.version !== body.p_expected_version) return err('version_conflict', String(row.version));
    const f = fields(body);
    if (f.activity_date !== row.activity_date) row.sort_order = nextOrder(f.activity_date);
    Object.assign(row, f);
    touch(row);
    return ok(row);
  }
  if (fn === 'set_activity_completed') { row.completed = !!body.p_completed; touch(row); return ok(row); }
  // delete_activity
  const isAdmin = me.role === 'admin';
  if (!isAdmin && row.created_by !== ctx.userId) return err('not_allowed');
  st.rows.splice(st.rows.indexOf(row), 1);
  return ok(true);
};
