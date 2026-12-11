import { TaskInputSchema, isValidTripId, parseDateInput, type TaskRow } from '@tripmate/core';

/**
 * Travel tasks (M9): one shared list per trip. Tasks are planning records only: nothing here
 * touches bookings, expenses or balances. The database decides who may do what; this layer validates,
 * sends the version the person started from, and turns error tokens into plain sentences.
 */
interface PgError {
  code?: string | undefined;
  message?: string | undefined;
}
type Reply<T> = PromiseLike<{ data: T | null; error: PgError | null }>;

export interface TasksClient {
  from(table: 'trip_tasks'): {
    select(columns: string): { eq(column: 'trip_id', value: string): { order(column: string, o: { ascending: boolean }): { order(column: string, o: { ascending: boolean }): Reply<TaskRow[]> } } };
  };
  rpc(fn: string, args: Record<string, unknown>): Reply<any>;
}

export type TaskErrorKind = 'unavailable' | 'archived' | 'missing' | 'conflict' | 'not_allowed' | 'invalid_assignee' | 'limit' | 'invalid' | 'auth' | 'network' | 'setup' | 'unknown';

export const TASK_MESSAGES = {
  unavailable: "We couldn't open this trip. It may have been removed, or you may not be a member.",
  archived: 'This trip is archived, so its tasks are read-only. Restore the trip to make changes.',
  missing: 'That task is no longer there. The list has been refreshed.',
  conflict: 'Someone else changed this task. The list has been refreshed, so please try again.',
  not_allowed: 'Only the person who added a task, or a trip admin, can delete it.',
  invalid_assignee: 'That person is no longer on the trip, so they cannot be given this task.',
  limit: 'This trip has reached its limit of 500 tasks. Delete some before adding more.',
  invalid: 'Some details are not allowed. Please check them and try again.',
  auth: 'Please sign in again to continue.',
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Tasks aren't set up on the server yet. The database update for planning still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
} as const;

export class TaskError extends Error {
  constructor(public readonly kind: TaskErrorKind, message: string, public readonly fieldErrors?: Record<string, string>) {
    super(message);
    this.name = 'TaskError';
  }
}

export function toTaskError(error: PgError): TaskError {
  const code = error.code ?? '';
  const text = error.message ?? '';
  const make = (k: TaskErrorKind) => new TaskError(k, TASK_MESSAGES[k]);
  if (text.includes('trip_not_found')) return make('unavailable');
  if (text.includes('trip_archived')) return make('archived');
  if (text.includes('version_conflict')) return make('conflict');
  if (text.includes('invalid_assignee')) return make('invalid_assignee');
  if (text.includes('not_allowed')) return make('not_allowed');
  if (text.includes('not_found')) return make('missing');
  if (text.includes('limit_reached')) return make('limit');
  if (text.includes('invalid_request')) return make('invalid');
  if (code === '28000' || text.includes('not_authenticated') || code === '42501') return make('auth');
  if (['PGRST202', '42883', '42P01', 'PGRST205'].includes(code)) return make('setup');
  if (code === '23514') {
    if (text.includes('title')) return new TaskError('invalid', 'Please fix the highlighted fields.', { title: 'Keep the title between 1 and 120 characters' });
    if (text.includes('description')) return new TaskError('invalid', 'Please fix the highlighted fields.', { description: 'The description can be at most 1000 characters' });
    return make('invalid');
  }
  if (/failed to fetch|network request failed|load failed|networkerror/i.test(text)) return make('network');
  return make('unknown');
}

const fromThrown = (e: unknown) => (e instanceof TaskError ? e : toTaskError({ message: e instanceof Error ? e.message : '' }));
const checkTrip = (tripId: string) => {
  if (!isValidTripId(tripId)) throw new TaskError('unavailable', TASK_MESSAGES.unavailable);
};

async function call<T>(client: TasksClient, fn: string, args: Record<string, unknown>): Promise<T> {
  try {
    const r = await client.rpc(fn, args);
    if (r.error) throw toTaskError(r.error);
    return r.data as T;
  } catch (e) {
    throw fromThrown(e);
  }
}

export const TASK_COLUMNS = 'id, trip_id, title, description, assigned_member_id, due_date, completed, completed_at, created_by, created_at, updated_by, updated_at, version';

export async function listTasks(client: TasksClient, tripId: string): Promise<TaskRow[]> {
  checkTrip(tripId);
  try {
    const r = await client.from('trip_tasks').select(TASK_COLUMNS).eq('trip_id', tripId).order('created_at', { ascending: true }).order('id', { ascending: true });
    if (r.error) throw toTaskError(r.error);
    return r.data ?? [];
  } catch (e) {
    throw fromThrown(e);
  }
}

export interface TaskForm {
  title: string;
  description: string;
  /** Active member id or '' for unassigned. */
  assignedMemberId: string;
  /** DD/MM/YYYY as typed; blank = no due date. */
  dueDate: string;
}
export type TaskFormResult = { ok: true; data: { title: string; description: string | null; assignedMemberId: string | null; dueDate: string | null } } | { ok: false; errors: Record<string, string> };

export function validateTaskForm(form: TaskForm): TaskFormResult {
  const errors: Record<string, string> = {};
  let dueIso: string | null = null;
  if (form.dueDate.trim() !== '') {
    dueIso = parseDateInput(form.dueDate);
    if (!dueIso) errors.dueDate = 'Enter a real date as DD/MM/YYYY';
  }
  const r = TaskInputSchema.safeParse({ title: form.title, description: form.description, assignedMemberId: form.assignedMemberId || null, dueDate: dueIso });
  if (!r.success) for (const i of r.error.issues) errors[String(i.path[0] === 'assignedMemberId' ? 'assignee' : i.path[0] === 'dueDate' ? 'dueDate' : i.path[0])] ??= i.message;
  if (Object.keys(errors).length > 0 || !r.success) return { ok: false, errors };
  return { ok: true, data: r.data };
}

export interface SaveTaskVars {
  tripId: string;
  taskId?: string | undefined;
  expectedVersion?: number | undefined;
  form: TaskForm;
}

export async function saveTask(client: TasksClient, vars: SaveTaskVars): Promise<TaskRow> {
  checkTrip(vars.tripId);
  const v = validateTaskForm(vars.form);
  if (!v.ok) throw new TaskError('invalid', 'Please fix the highlighted fields.', v.errors);
  const common = { p_title: v.data.title, p_description: v.data.description, p_assigned_member_id: v.data.assignedMemberId, p_due_date: v.data.dueDate };
  if (vars.taskId) {
    if (typeof vars.expectedVersion !== 'number') throw new TaskError('unknown', TASK_MESSAGES.unknown);
    return call(client, 'update_task', { p_trip_id: vars.tripId, p_task_id: vars.taskId, p_expected_version: vars.expectedVersion, ...common });
  }
  return call(client, 'add_task', { p_trip_id: vars.tripId, ...common });
}

export function setTaskCompleted(client: TasksClient, v: { tripId: string; taskId: string; completed: boolean }) {
  checkTrip(v.tripId);
  return call<TaskRow>(client, 'set_task_completed', { p_trip_id: v.tripId, p_task_id: v.taskId, p_completed: v.completed });
}

export function deleteTask(client: TasksClient, v: { tripId: string; taskId: string }) {
  checkTrip(v.tripId);
  return call<boolean>(client, 'delete_task', { p_trip_id: v.tripId, p_task_id: v.taskId });
}
