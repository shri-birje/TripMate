import { z } from 'zod';
import { calendarDayNumber } from './tripDetails';

/** Travel task rules (M9). Mirrors public.trip_tasks. */
export const TASK_LIMITS = { title: 120, description: 1000, perTrip: 500 } as const;

export const TaskInputSchema = z.object({
  title: z.string().trim().min(1, 'Add a title').max(TASK_LIMITS.title, `Keep it under ${TASK_LIMITS.title + 1} characters`),
  description: z.string().trim().max(TASK_LIMITS.description).nullish().transform((v) => (v ? v : null)),
  assignedMemberId: z.string().uuid().nullish().transform((v) => v ?? null),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => calendarDayNumber(d) !== null, 'Pick a real date').nullish().transform((v) => v ?? null),
});
export type TaskInput = z.output<typeof TaskInputSchema>;

export interface TaskRow {
  id: string; trip_id: string; title: string; description: string | null; assigned_member_id: string | null; due_date: string | null;
  completed: boolean; completed_at: string | null; created_by: string; created_at: string; updated_by: string | null; updated_at: string; version: number;
}

/** Overdue = not completed AND due_date strictly before `todayIso` (a calendar day the caller supplies; due today is NOT overdue). */
export function isTaskOverdue(t: Pick<TaskRow, 'completed' | 'due_date'>, todayIso: string): boolean {
  if (t.completed || !t.due_date) return false;
  const d = calendarDayNumber(t.due_date), today = calendarDayNumber(todayIso);
  return d !== null && today !== null && d < today;
}

export type TaskFilter = 'all' | 'assigned_to_me' | 'completed';
export function filterTasks<T extends Pick<TaskRow, 'completed' | 'assigned_member_id'>>(tasks: readonly T[], filter: TaskFilter, myMemberId: string | null): T[] {
  switch (filter) {
    case 'completed': return tasks.filter((t) => t.completed);
    case 'assigned_to_me': return tasks.filter((t) => !t.completed && myMemberId !== null && t.assigned_member_id === myMemberId);
    default: return [...tasks];
  }
}

/** Open tasks first (overdue, then by due date, undated last, then created), completed tasks last (latest completed first). */
export function sortTasks<T extends TaskRow>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.completed) return (b.completed_at ?? '').localeCompare(a.completed_at ?? '') || a.id.localeCompare(b.id);
    const da = a.due_date ?? '9999-99-99', db = b.due_date ?? '9999-99-99';
    return da.localeCompare(db) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  });
}

export function taskCounts(tasks: readonly TaskRow[], todayIso: string, myMemberId: string | null) {
  return {
    open: tasks.filter((t) => !t.completed).length,
    overdue: tasks.filter((t) => isTaskOverdue(t, todayIso)).length,
    assigned_to_me: filterTasks(tasks, 'assigned_to_me', myMemberId).length,
    completed: tasks.filter((t) => t.completed).length,
  };
}

/** Who a task is assigned to, for display: "Unassigned", the name, or "Former member" if they left or were removed. */
export function assigneeLabel(member: { display_name: string; status: string } | null | undefined, assignedId: string | null): string {
  if (!assignedId) return 'Unassigned';
  if (!member) return 'Former member';
  return member.status === 'active' ? member.display_name : 'Former member';
}
