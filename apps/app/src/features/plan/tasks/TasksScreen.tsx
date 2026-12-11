import { useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { filterTasks, isTaskOverdue, sortTasks, taskCounts, type TaskFilter, type TaskRow, type TripDetails } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { CheckRow } from '../../../components/CheckRow';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { SlidingSegments } from '../../../components/SlidingSegments';
import { LoadState, TaskListSkeleton } from '../../../components/skeletons';
import { breakpoints, spacing } from '../../../theme/tokens';
import { useUserId } from '../../auth/AuthProvider';
import { memberDirectory, personName } from '../packing/MemberPicker';
import { OverdueTag, dueLabel, localTodayIso, stampLabel } from './TaskParts';
import { TaskEditor } from './TaskEditor';
import { useCompleteTask, useDeleteTask, useTasks } from './tasksApi';

function TaskRowView({ task, details, today, readOnly, canDelete, onToggle, onEdit, onDelete }: { task: TaskRow; details: TripDetails; today: string; readOnly: boolean; canDelete: boolean; onToggle: () => void; onEdit: () => void; onDelete: () => void }) {
  const dir = memberDirectory(details.members, details.formerMembers);
  const overdue = isTaskOverdue(task, today);
  const assignee = task.assigned_member_id ? personName(dir, task.assigned_member_id) : null;
  const created = `Added by ${personNameByUser(details, task.created_by)} on ${stampLabel(task.created_at)}`;
  const edited = task.updated_by && task.updated_at !== task.created_at ? ` · Updated by ${personNameByUser(details, task.updated_by)} on ${stampLabel(task.updated_at)}` : '';
  return (
    <View testID={`task-${task.id}`} style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <View style={{ flex: 1 }}>
          <CheckRow testID={`task-toggle-${task.id}`} label={task.title} checked={task.completed} onToggle={onToggle} disabled={readOnly} />
        </View>
        {!readOnly && (
          <>
            <Button testID={`task-edit-${task.id}`} label="Edit" variant="ghost" size="sm" onPress={onEdit} />
            {canDelete && <Button testID={`task-delete-${task.id}`} label="Delete" variant="ghost" size="sm" onPress={onDelete} />}
          </>
        )}
      </View>
      <View style={{ paddingLeft: 24 + spacing.md, gap: 2 }}>
        {task.description ? <AppText tone="secondary">{task.description}</AppText> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
          {task.due_date && <AppText variant="small" tone="secondary" testID={`task-due-${task.id}`}>Due {dueLabel(task.due_date)}</AppText>}
          {overdue && <OverdueTag testID={`task-overdue-${task.id}`} />}
          <AppText variant="small" tone="secondary" testID={`task-assignee-${task.id}`}>{assignee ?? 'Unassigned'}</AppText>
        </View>
        <AppText variant="small" tone="secondary" testID={`task-meta-${task.id}`}>{created}{edited}</AppText>
      </View>
    </View>
  );
}

/** Task rows record the creator's account id; map it to a person on this trip (or "Former member"). */
function personNameByUser(details: TripDetails, userId: string | null): string {
  const m = details.members.find((x) => x.userId === userId);
  return m ? m.displayName : 'a former member';
}

export function TasksScreen({ details }: { details: TripDetails }) {
  const { width } = useWindowDimensions();
  const userId = useUserId();
  const tripId = details.trip.id;
  const archived = details.trip.status === 'archived';
  const tasks = useTasks(tripId);
  const complete = useCompleteTask(tripId);
  const del = useDeleteTask(tripId);
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<TaskRow | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const today = localTodayIso();
  const me = details.members.find((m) => m.userId === userId);
  const isAdmin = me?.role === 'admin';
  const all = tasks.data ?? [];
  const counts = taskCounts(all, today, me?.id ?? null);
  const shown = sortTasks(filterTasks(all, filter, me?.id ?? null));
  const wide = width >= breakpoints.desktop;
  // Two equal columns sized from the measured list width, so the right column ends flush with the page (percent widths plus a gap never add up exactly).
  const [listWidth, setListWidth] = useState(0);
  const colWidth = wide && listWidth > 0 ? (listWidth - spacing.sm) / 2 : undefined;

  return (
    <View style={{ gap: spacing.md }}>
      <AppText tone="secondary" testID="tasks-helper">Tasks are shared notes for the group. Adding or finishing one does not book, pay or split anything.</AppText>
      {archived && <Banner kind="info" testID="tasks-archived-note">This trip is archived, so tasks are read-only.</Banner>}
      {actionError && <Banner kind="error" testID="tasks-action-error">{actionError}</Banner>}
      <LoadState
        pending={tasks.isPending}
        error={tasks.error && !tasks.data ? tasks.error.message : null}
        onRetry={() => void tasks.refetch()}
        retrying={tasks.isFetching}
        testIDPrefix="tasks"
        skeleton={<TaskListSkeleton testID="tasks-loading" />}
      >
        <SlidingSegments<TaskFilter>
          label="Show tasks"
          testIDPrefix="tasks-filter"
          options={[
            { value: 'all', label: 'All' },
            { value: 'assigned_to_me', label: 'Assigned to me', count: counts.assigned_to_me },
            { value: 'completed', label: 'Completed', count: counts.completed },
          ]}
          value={filter}
          onChange={setFilter}
        />
        {!archived && !adding && (
          <View style={{ flexDirection: 'row' }}>
            <Button testID="tasks-add-open" label="Add task" size="sm" onPress={() => setAdding(true)} />
          </View>
        )}
        {adding && !archived && <TaskEditor details={details} task={null} onClose={() => setAdding(false)} />}
        {all.length === 0 ? (
          <Card testID="tasks-empty">
            <AppText variant="heading">No tasks yet</AppText>
            <AppText tone="secondary">{archived ? 'No tasks were added before the trip was archived.' : 'Add things the group needs to sort out, like booking a cab or collecting permits, and say who is on it.'}</AppText>
          </Card>
        ) : shown.length === 0 ? (
          <Card testID="tasks-filter-empty">
            <AppText tone="secondary">{filter === 'completed' ? 'No tasks are completed yet.' : 'Nothing is assigned to you right now.'}</AppText>
          </Card>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }} onLayout={(e) => setListWidth(e.nativeEvent.layout.width)}>
            {shown.map((t) => (
              <View key={t.id} style={{ width: colWidth ?? '100%' }}>
                {editing === t.id ? (
                  <TaskEditor details={details} task={t} onClose={() => setEditing(null)} />
                ) : (
                  <Card>
                    <TaskRowView
                      task={t}
                      details={details}
                      today={today}
                      readOnly={archived}
                      canDelete={isAdmin || t.created_by === userId}
                      onToggle={() => { setActionError(null); complete.mutate({ taskId: t.id, completed: !t.completed }, { onError: (e) => setActionError(e.message) }); }}
                      onEdit={() => { setEditing(t.id); setAdding(false); }}
                      onDelete={() => { del.reset(); setToDelete(t); }}
                    />
                  </Card>
                )}
              </View>
            ))}
          </View>
        )}
      </LoadState>
      <ConfirmDialog
        visible={toDelete !== null}
        title="Delete this task?"
        message={toDelete ? `"${toDelete.title}" will be removed for everyone on the trip.` : ''}
        confirmLabel="Delete"
        busy={del.isPending}
        error={del.error?.message ?? null}
        onCancel={() => setToDelete(null)}
        onConfirm={() => toDelete && del.mutate({ taskId: toDelete.id }, { onSuccess: () => setToDelete(null) })}
      />
    </View>
  );
}
