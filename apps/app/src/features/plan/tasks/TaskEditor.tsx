import { useState } from 'react';
import { View } from 'react-native';
import { isoToDmy, type TaskRow, type TripDetails } from '@tripmate/core';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { TextField } from '../../../components/TextField';
import { spacing } from '../../../theme/tokens';
import { DateField } from '../../trips/DateField';
import { MemberPicker } from '../packing/MemberPicker';
import { useSaveTask } from './tasksApi';
import { localTodayIso } from './TaskParts';

/** Add or edit one task. Tasks are planning notes: saving one never books, pays or splits anything. */
export function TaskEditor({ details, task, onClose }: { details: TripDetails; task: TaskRow | null; onClose: () => void }) {
  const save = useSaveTask(details.trip.id);
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [assignee, setAssignee] = useState(task?.assigned_member_id ?? '');
  const [due, setDue] = useState(task?.due_date ? isoToDmy(task.due_date) : '');
  const formerSelected = assignee !== '' && !details.members.some((m) => m.id === assignee);
  const fe = save.error?.fieldErrors ?? {};
  const submit = () =>
    save.mutate({ tripId: details.trip.id, taskId: task?.id, expectedVersion: task?.version, form: { title, description, assignedMemberId: assignee, dueDate: due } }, { onSuccess: onClose });
  return (
    <Card testID={task ? `task-editor-${task.id}` : 'task-editor-new'}>
      <TextField testID="task-title" label="Task" value={title} onChangeText={setTitle} error={fe.title} maxLength={120} autoFocus={!task} />
      <TextField testID="task-description" label="Details (optional)" value={description} onChangeText={setDescription} error={fe.description} multiline maxLength={1000} />
      <View style={{ maxWidth: 260 }}>
        <DateField testID="task-due" label="Due date (optional)" value={due} onChangeText={setDue} error={fe.dueDate} placeholder="DD/MM/YYYY" initialViewIso={localTodayIso()} />
      </View>
      <MemberPicker label="Assigned to" members={details.members} value={assignee} onChange={setAssignee} testIDPrefix="task-assign" formerSelected={formerSelected} />
      {save.error && !save.error.fieldErrors && <Banner kind="error" testID="task-error">{save.error.message}</Banner>}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button testID="task-save" label={task ? 'Save' : 'Add task'} onPress={submit} loading={save.isPending} size="sm" />
        <Button testID="task-cancel" label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} size="sm" />
      </View>
    </Card>
  );
}
