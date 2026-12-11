import { useState } from 'react';
import { View } from 'react-native';
import { parseDateInput, type ActivityRow, type DestinationPlace } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { NumericField } from '../../../components/NumericField';
import { TextField } from '../../../components/TextField';
import { spacing } from '../../../theme/tokens';
import { DateField } from '../../trips/DateField';
import { PlaceField } from '../../places/PlaceField';
import { emptyForm, formFromActivity, validateForm, type ActivityFormErrors, type ActivityFormValues } from './itineraryLogic';
import type { ActivityInput } from '@tripmate/core';

interface Props {
  /** null = a new activity on `defaultDate`. */
  activity: ActivityRow | null;
  defaultDate: string;
  currency: string;
  tripStart: string;
  busy: boolean;
  error: string | null;
  onSubmit: (input: ActivityInput) => void;
  onCancel: () => void;
}

/** Add / edit an activity. Validation uses the core schema first; the database checks again. Cost is an ESTIMATE in the trip currency. */
export function ActivityForm({ activity, defaultDate, currency, tripStart, busy, error, onSubmit, onCancel }: Props) {
  const [v, setV] = useState<ActivityFormValues>(() => (activity ? formFromActivity(activity) : emptyForm(defaultDate)));
  const [errors, setErrors] = useState<ActivityFormErrors>({});
  const set = <K extends keyof ActivityFormValues>(k: K, val: ActivityFormValues[K]) => { setV((p) => ({ ...p, [k]: val })); setErrors((p) => ({ ...p, [k]: undefined })); };
  const place: DestinationPlace | null = v.lat !== null && v.lng !== null ? { address: v.address || null, lat: v.lat, lng: v.lng } : null;

  function submit() {
    if (busy) return;
    const r = validateForm(v);
    if ('errors' in r) { setErrors(r.errors); return; }
    onSubmit(r.input);
  }

  return (
    <Card testID="activity-form">
      <AppText variant="heading" testID="activity-form-title">{activity ? 'Edit activity' : 'Add an activity'}</AppText>
      <TextField testID="activity-title" label="What are you doing?" value={v.title} onChangeText={(t) => set('title', t)} error={errors.title} placeholder="Visit the fort" maxLength={120} autoCapitalize="sentences" />
      <DateField testID="activity-date" label="Day" value={v.date} onChangeText={(t) => set('date', t)} error={errors.date} placeholder="28/12/2026" initialViewIso={parseDateInput(v.date) ?? tripStart} />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><TextField testID="activity-start" label="Starts (optional)" value={v.start} onChangeText={(t) => set('start', t)} error={errors.start} placeholder="09:00" maxLength={5} keyboardType="numbers-and-punctuation" /></View>
        <View style={{ flex: 1 }}><TextField testID="activity-end" label="Ends (optional)" value={v.end} onChangeText={(t) => set('end', t)} error={errors.end} placeholder="10:30" maxLength={5} keyboardType="numbers-and-punctuation" /></View>
      </View>
      <PlaceField
        testID="activity-location" testIDPrefix="activity-place" label="Place (optional)" value={v.location} placeholder="Where is it?" maxLength={200}
        onChangeText={(t) => set('location', t)} error={errors.location} place={place}
        onPlaceChange={(p) => setV((prev) => ({ ...prev, address: p?.address ?? '', lat: p?.lat ?? null, lng: p?.lng ?? null }))}
      />
      <TextField testID="activity-notes" label="Notes (optional)" value={v.notes} onChangeText={(t) => set('notes', t)} error={errors.notes} multiline maxLength={2000} autoCapitalize="sentences" />
      <NumericField kind="money" testID="activity-cost" label={`Estimated cost, ${currency} (optional)`} value={v.cost} onChangeText={(t) => set('cost', t)} error={errors.cost}
        helper="A planning estimate only. It is not an expense and never changes balances." placeholder="500" />
      {error && <Banner kind="error" testID="activity-form-error">{error}</Banner>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button testID="activity-save" label={activity ? 'Save changes' : 'Add activity'} onPress={submit} loading={busy} />
        <Button testID="activity-cancel" label="Cancel" variant="ghost" onPress={onCancel} disabled={busy} />
      </View>
    </Card>
  );
}
