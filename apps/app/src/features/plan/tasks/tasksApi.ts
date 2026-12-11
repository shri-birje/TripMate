import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaskRow } from '@tripmate/core';
import { supabase } from '../../../lib/supabase';
import { useUserId } from '../../auth/AuthProvider';
import { TaskError, deleteTask, listTasks, saveTask, setTaskCompleted, type SaveTaskVars, type TasksClient } from './tasksService';

const client = supabase as unknown as TasksClient | null;

export const tasksKey = (userId: string | null, tripId: string) => ['tasks', userId, tripId] as const;
/** Shared with the Plan hub. */
const planSummaryKey = (tripId: string) => ['plan-summary', tripId] as const;

export function useTasks(tripId: string) {
  const userId = useUserId();
  return useQuery<TaskRow[], TaskError>({
    queryKey: tasksKey(userId, tripId),
    queryFn: () => listTasks(client!, tripId),
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
    retry: (count, e) => e.kind === 'network' && count < 1,
  });
}

function useRefresh(tripId: string) {
  const userId = useUserId();
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: tasksKey(userId, tripId) }), qc.invalidateQueries({ queryKey: planSummaryKey(tripId) })]);
}

export function useSaveTask(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<TaskRow, TaskError, SaveTaskVars>({ mutationFn: (v) => saveTask(client!, v), onSettled: refresh });
}
export function useCompleteTask(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<TaskRow, TaskError, { taskId: string; completed: boolean }>({ mutationFn: (v) => setTaskCompleted(client!, { tripId, ...v }), onSettled: refresh });
}
export function useDeleteTask(tripId: string) {
  const refresh = useRefresh(tripId);
  return useMutation<boolean, TaskError, { taskId: string }>({ mutationFn: (v) => deleteTask(client!, { tripId, ...v }), onSettled: refresh });
}
