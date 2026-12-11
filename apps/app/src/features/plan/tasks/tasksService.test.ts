import { describe, expect, it } from 'vitest';
import { TaskError, deleteTask, listTasks, saveTask, setTaskCompleted, toTaskError, validateTaskForm, type TasksClient } from './tasksService';

const TRIP = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const TASK = '4f2504e0-4f89-11d3-9a0c-0305e82c3302';
const MEMBER = '5f2504e0-4f89-11d3-9a0c-0305e82c3303';

function fake(reply: { data?: unknown; error?: { code?: string; message?: string } | null } = { data: {} }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const client: TasksClient = {
    from: () => ({ select: () => ({ eq: (_c, v) => ({ order: (a) => ({ order: (b) => { reads.push(`${v}:${a}:${b}`); return Promise.resolve({ data: (reply.data as never) ?? [], error: reply.error ?? null }); } }) }) }) }),
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply.data ?? null, error: reply.error ?? null }); },
  };
  return { client, calls, reads };
}
const fail = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as TaskError; } throw new Error('expected failure'); };
const form = (over = {}) => ({ title: '  Book cab ', description: '', assignedMemberId: '', dueDate: '', ...over });

describe('error mapping', () => {
  it.each([['trip_not_found', 'unavailable'], ['trip_archived', 'archived'], ['version_conflict', 'conflict'], ['not_allowed', 'not_allowed'], ['not_found', 'missing'], ['invalid_assignee', 'invalid_assignee'], ['limit_reached', 'limit'], ['not_authenticated', 'auth']])('%s -> %s', (t, k) => {
    expect(toTaskError({ message: t }).kind).toBe(k);
  });
  it('maps title constraints to the field and hides raw text', () => {
    expect(toTaskError({ code: '23514', message: 'trip_tasks_title_length' }).fieldErrors?.title).toBeTruthy();
    expect(toTaskError({ message: 'boom internal_detail' }).message).not.toContain('internal_detail');
    expect(toTaskError({ message: 'Failed to fetch' }).kind).toBe('network');
  });
});

describe('validateTaskForm', () => {
  it('converts the typed date to ISO and cleans fields', () => {
    expect(validateTaskForm(form({ dueDate: '05/01/2027', assignedMemberId: MEMBER, description: ' note ' }))).toEqual({ ok: true, data: { title: 'Book cab', description: 'note', assignedMemberId: MEMBER, dueDate: '2027-01-05' } });
    expect(validateTaskForm(form())).toEqual({ ok: true, data: { title: 'Book cab', description: null, assignedMemberId: null, dueDate: null } });
  });
  it('rejects a blank title, an impossible date and an over-long description', () => {
    expect(validateTaskForm(form({ title: ' ' }))).toMatchObject({ ok: false, errors: { title: expect.any(String) } });
    expect(validateTaskForm(form({ dueDate: '31/02/2027' }))).toMatchObject({ ok: false, errors: { dueDate: expect.any(String) } });
    expect(validateTaskForm(form({ description: 'x'.repeat(1001) })).ok).toBe(false);
  });
});

describe('calls', () => {
  it('lists in creation order', async () => {
    const f = fake({ data: [] });
    await listTasks(f.client, TRIP);
    expect(f.reads).toEqual([`${TRIP}:created_at:id`]);
    expect((await fail(listTasks(f.client, 'bad'))).kind).toBe('unavailable');
  });
  it('adds with named arguments and edits with the expected version', async () => {
    const f = fake();
    await saveTask(f.client, { tripId: TRIP, form: form({ dueDate: '05/01/2027' }) });
    await saveTask(f.client, { tripId: TRIP, taskId: TASK, expectedVersion: 3, form: form({ assignedMemberId: MEMBER }) });
    expect(f.calls[0]).toEqual({ fn: 'add_task', args: { p_trip_id: TRIP, p_title: 'Book cab', p_description: null, p_assigned_member_id: null, p_due_date: '2027-01-05' } });
    expect(f.calls[1]!.fn).toBe('update_task');
    expect(f.calls[1]!.args).toMatchObject({ p_task_id: TASK, p_expected_version: 3, p_assigned_member_id: MEMBER });
  });
  it('does not call the server for invalid input or an edit without a version', async () => {
    const f = fake();
    expect((await fail(saveTask(f.client, { tripId: TRIP, form: form({ title: '' }) }))).fieldErrors?.title).toBeTruthy();
    expect((await fail(saveTask(f.client, { tripId: TRIP, taskId: TASK, form: form() }))).kind).toBe('unknown');
    expect(f.calls).toEqual([]);
  });
  it('reports a stale edit as a conflict and completes / deletes through their RPCs', async () => {
    expect((await fail(saveTask(fake({ error: { message: 'version_conflict' } }).client, { tripId: TRIP, taskId: TASK, expectedVersion: 1, form: form() }))).kind).toBe('conflict');
    const f = fake({ data: true });
    await setTaskCompleted(f.client, { tripId: TRIP, taskId: TASK, completed: true });
    await deleteTask(f.client, { tripId: TRIP, taskId: TASK });
    expect(f.calls.map((c) => c.fn)).toEqual(['set_task_completed', 'delete_task']);
    expect(f.calls[0]!.args).toEqual({ p_trip_id: TRIP, p_task_id: TASK, p_completed: true });
  });
});
