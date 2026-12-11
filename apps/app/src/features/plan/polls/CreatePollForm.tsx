import { useState } from 'react';
import { View } from 'react-native';
import { POLL_LIMITS } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { TextField } from '../../../components/TextField';
import { spacing } from '../../../theme/tokens';
import { checkPollInput } from './pollsService';

interface Props {
  busy: boolean;
  /** A message from the last attempt (the database said no). */
  error: string | null;
  onCreate: (question: string, options: string[]) => void;
  onCancel: () => void;
}

export function CreatePollForm({ busy, error, onCreate, onCancel }: Props) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [errors, setErrors] = useState<{ question?: string; options?: string }>({});

  const setOption = (i: number, v: string) => setOptions((o) => o.map((x, k) => (k === i ? v : x)));
  const submit = () => {
    if (busy) return;
    const r = checkPollInput(question, options);
    if (!r.ok) {
      setErrors({ ...(r.question ? { question: r.question } : {}), ...(r.options ? { options: r.options } : {}) });
      return;
    }
    setErrors({});
    onCreate(r.question, r.options);
  };

  return (
    <Card testID="poll-form">
      <AppText variant="heading">New poll</AppText>
      <TextField testID="poll-question-input" label="Question" value={question} onChangeText={setQuestion} maxLength={POLL_LIMITS.question} error={errors.question} placeholder="Where should we eat on day 2?" />
      <View style={{ gap: spacing.sm }}>
        {options.map((o, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <TextField testID={`poll-option-input-${i}`} label={`Option ${i + 1}`} value={o} onChangeText={(v) => setOption(i, v)} maxLength={POLL_LIMITS.label} />
            </View>
            {options.length > POLL_LIMITS.minOptions ? (
              <Button testID={`poll-remove-option-${i}`} label="Remove" variant="ghost" size="sm" onPress={() => setOptions((x) => x.filter((_, k) => k !== i))} />
            ) : null}
          </View>
        ))}
        {errors.options ? <Banner kind="error" testID="poll-options-error">{errors.options}</Banner> : null}
        {options.length < POLL_LIMITS.maxOptions ? (
          <Button testID="poll-add-option" label="Add option" variant="secondary" size="sm" onPress={() => setOptions((x) => [...x, ''])} />
        ) : (
          <AppText variant="small" tone="secondary">You have reached the maximum of {POLL_LIMITS.maxOptions} options.</AppText>
        )}
        <AppText variant="small" tone="secondary" testID="poll-immutable-note">Options can't be changed after the poll is created.</AppText>
      </View>
      {error ? <Banner kind="error" testID="poll-create-error">{error}</Banner> : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
        <Button testID="poll-create-submit" label="Create poll" loading={busy} onPress={submit} />
        <Button testID="poll-create-cancel" label="Cancel" variant="ghost" disabled={busy} onPress={onCancel} />
      </View>
    </Card>
  );
}
