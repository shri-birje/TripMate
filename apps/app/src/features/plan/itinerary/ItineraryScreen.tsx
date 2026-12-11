import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { estimatedTotalMinor, formatTime12, groupActivitiesByDay, isTripAdmin, moveId, type ActivityDay, type ActivityInput, type ActivityRow, type TripDetails } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Icon } from '../../../components/Icon';
import { ItinerarySkeleton, LoadState } from '../../../components/skeletons';
import { formatMoney } from '../../../lib/format';
import { todayIso } from '../../../lib/today';
import { useTheme } from '../../../theme/ThemeProvider';
import { radius, spacing } from '../../../theme/tokens';
import { useUserId } from '../../auth/AuthProvider';
import { ArchivedNote, EmptyCard } from '../shared/PlanParts';
import { PlanError } from '../shared/planErrors';
import { ActivityForm } from './ActivityForm';
import { useActivities, useActivityMutations } from './itineraryApi';
import { canDeleteActivity, dayLabel, initialDay, timeRangeText } from './itineraryLogic';

type Editing = { kind: 'add' } | { kind: 'edit'; id: string } | null;

/** The itinerary of one trip: a day strip, the selected day as a timeline, and estimated (planning-only) totals. */
export function ItineraryScreen({ details }: { details: TripDetails }) {
  const { trip } = details;
  const userId = useUserId();
  const q = useActivities(trip.id);
  const archived = trip.status === 'archived';
  return (
    <LoadState
      pending={q.isPending}
      error={q.error && !q.data ? q.error.message : null}
      onRetry={() => void q.refetch()}
      retrying={q.isFetching}
      skeleton={<ItinerarySkeleton testID="itinerary-loading" />}
      testIDPrefix="itinerary"
    >
      {q.data && <Loaded details={details} rows={q.data} userId={userId} archived={archived} refetch={() => void q.refetch()} />}
    </LoadState>
  );
}

function Loaded({ details, rows, userId, archived, refetch }: { details: TripDetails; rows: ActivityRow[]; userId: string | null; archived: boolean; refetch: () => void }) {
  const { trip } = details;
  const { colors } = useTheme();
  const m = useActivityMutations(trip.id);
  const isAdmin = isTripAdmin(details, userId);
  const days = useMemo(() => groupActivitiesByDay(rows, trip.startDate, trip.endDate), [rows, trip.startDate, trip.endDate]);
  const today = todayIso();
  const [picked, setPicked] = useState<string | null>(null);
  const selectedDate = days.find((d) => d.date === picked)?.date ?? initialDay(days, today);
  const day = days.find((d) => d.date === selectedDate) ?? null;
  const [editing, setEditing] = useState<Editing>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<PlanError | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ActivityRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const busy = m.add.isPending || m.update.isPending || m.remove.isPending || m.complete.isPending || m.reorder.isPending;
  const overall = estimatedTotalMinor(rows);
  const done = rows.filter((r) => r.completed).length;
  const editRow = editing?.kind === 'edit' ? rows.find((r) => r.id === editing.id) ?? null : null;

  function reload() { setActionError(null); setFormError(null); setEditing(null); refetch(); }
  function save(input: ActivityInput) {
    setFormError(null);
    const onSuccess = (r: ActivityRow) => { setEditing(null); setPicked(r.activity_date); };
    const onError = (e: PlanError) => (e.kind === 'conflict' || e.kind === 'not_found' ? (setEditing(null), setActionError(e)) : setFormError(e.message));
    if (editing?.kind === 'edit' && editRow) m.update.mutate({ id: editRow.id, version: editRow.version, input }, { onSuccess, onError });
    else m.add.mutate(input, { onSuccess, onError });
  }
  const act = <T,>(fn: (cb: { onError: (e: PlanError) => void; onSuccess: () => void }) => T) => { setActionError(null); fn({ onError: setActionError, onSuccess: () => undefined }); };
  function move(d: ActivityDay, i: number, by: -1 | 1) {
    const ids = d.activities.map((a) => a.id);
    act((cb) => m.reorder.mutate({ date: d.date, ids: moveId(ids, i, i + by) }, cb));
  }

  return (
    <>
      {archived && <ArchivedNote testID="itinerary-archived" />}
      {actionError && (
        <Card>
          <Banner kind="error" testID="itinerary-action-error">{actionError.message}</Banner>
          <Button testID="itinerary-reload" label="Reload latest" variant="secondary" onPress={reload} />
        </Card>
      )}

      <Card testID="itinerary-summary">
        <AppText variant="eyebrow" tone="secondary">Estimated (planning only)</AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.lg, rowGap: spacing.xs, alignItems: 'baseline' }}>
          <AppText variant="title" testID="itinerary-total">{formatMoney(overall, trip.currency)}</AppText>
          <AppText tone="secondary" testID="itinerary-progress">{rows.length === 0 ? 'No activities yet' : `${done} of ${rows.length} done`}</AppText>
        </View>
        <AppText variant="small" tone="secondary">Estimates for the whole trip. They are not spending and never change balances.</AppText>
      </Card>

      {days.length > 0 && selectedDate && (
        <DayStrip days={days} selected={selectedDate} onSelect={(d) => { setPicked(d); setEditing(null); }} today={today} />
      )}

      {editing && (
        <ActivityForm
          key={editing.kind === 'edit' ? editing.id : 'new'}
          activity={editRow}
          defaultDate={selectedDate ?? trip.startDate}
          currency={trip.currency}
          tripStart={trip.startDate}
          busy={m.add.isPending || m.update.isPending}
          error={formError}
          onSubmit={save}
          onCancel={() => { setEditing(null); setFormError(null); }}
        />
      )}

      {day ? (
        <Card testID="itinerary-day">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
            <View style={{ flexShrink: 1, gap: 2 }}>
              <AppText variant="heading" testID="itinerary-day-title">{dayLabel(day.date)}</AppText>
              {day.outsideTrip && <AppText variant="small" tone="warn" testID="itinerary-day-outside">Outside trip dates. Your activities here are kept.</AppText>}
              <AppText variant="small" tone="secondary" testID="itinerary-day-total">{`Estimated for this day: ${formatMoney(day.estimatedTotalMinor, trip.currency)}`}</AppText>
            </View>
            {!archived && !editing && <Button testID="itinerary-add" label="Add activity" size="sm" onPress={() => { setFormError(null); setActionError(null); setEditing({ kind: 'add' }); }} />}
          </View>
          {day.activities.length === 0 ? (
            <AppText tone="secondary" testID="itinerary-day-empty">{archived ? 'Nothing planned for this day.' : 'Nothing planned for this day yet. Add the first activity.'}</AppText>
          ) : (
            <View testID="itinerary-list">
              {day.activities.map((a, i) => (
                <ActivityRowView
                  key={a.id}
                  a={a}
                  last={i === day.activities.length - 1}
                  first={i === 0}
                  currency={trip.currency}
                  readOnly={archived}
                  canDelete={canDeleteActivity(a, userId, isAdmin)}
                  busy={busy}
                  onToggle={() => act((cb) => m.complete.mutate({ id: a.id, completed: !a.completed }, cb))}
                  onEdit={() => { setFormError(null); setActionError(null); setEditing({ kind: 'edit', id: a.id }); }}
                  onDelete={() => { setDeleteError(null); setConfirmDelete(a); }}
                  onMove={(by) => move(day, i, by)}
                />
              ))}
            </View>
          )}
        </Card>
      ) : (
        <EmptyCard testID="itinerary-empty" title="No days to plan yet" text="This trip has no readable dates, so there are no days to show.">{null}</EmptyCard>
      )}

      {rows.length === 0 && (
        <EmptyCard testID="itinerary-empty-all" title="Start the itinerary" text={archived ? 'Nothing was planned for this trip.' : 'Pick a day above and add what you plan to do. Everyone on the trip can add and reorder activities.'}>{null}</EmptyCard>
      )}

      <ConfirmDialog
        visible={confirmDelete !== null}
        title="Delete this activity?"
        message={confirmDelete ? `Delete "${confirmDelete.title}" from the itinerary? This cannot be undone.` : ''}
        confirmLabel="Delete activity"
        busy={m.remove.isPending}
        error={deleteError}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (!confirmDelete || m.remove.isPending) return;
          m.remove.mutate(confirmDelete.id, {
            onSuccess: () => setConfirmDelete(null),
            onError: (e) => (e.kind === 'network' || e.kind === 'unknown' ? setDeleteError(e.message) : (setConfirmDelete(null), setActionError(e))),
          });
        }}
      />
      <View style={{ height: 1, backgroundColor: colors.border, opacity: 0 }} />
    </>
  );
}

function DayStrip({ days, selected, onSelect, today }: { days: ActivityDay[]; selected: string; onSelect: (d: string) => void; today: string }) {
  const { colors } = useTheme();
  const firstInRange = days.findIndex((d) => !d.outsideTrip);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="itinerary-days" accessibilityLabel="Days" contentContainerStyle={{ gap: spacing.sm, paddingVertical: 2 }}>
      {days.map((d, i) => {
        const on = d.date === selected;
        const num = d.outsideTrip ? null : i - Math.max(firstInRange, 0) + 1;
        return (
          <Pressable
            key={d.date}
            testID={`itinerary-day-${d.date}`}
            role="tab"
            aria-selected={on}
            aria-label={`${dayLabel(d.date)}${d.outsideTrip ? ', outside trip dates' : ''}, ${d.activities.length} ${d.activities.length === 1 ? 'activity' : 'activities'}`}
            onPress={() => onSelect(d.date)}
            style={{
              minWidth: 76, minHeight: 56, paddingHorizontal: spacing.sm + 2, paddingVertical: spacing.sm, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', gap: 1,
              backgroundColor: on ? colors.primary : colors.surface, borderWidth: 1, borderColor: on ? colors.primary : colors.border, borderStyle: d.outsideTrip ? 'dashed' : 'solid',
            }}
          >
            <AppText variant="small" style={{ fontWeight: '600', color: on ? colors.onPrimary : colors.textSecondaryOnSurface }}>{num !== null ? `Day ${num}${d.date === today ? ' · Today' : ''}` : 'Outside'}</AppText>
            <AppText style={{ fontWeight: '600', color: on ? colors.onPrimary : colors.textPrimary }}>{dayLabel(d.date)}</AppText>
            {d.activities.length > 0 && <AppText variant="small" style={{ color: on ? colors.onPrimary : colors.textSecondaryOnSurface }}>{`${d.activities.length} planned`}</AppText>}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

interface RowProps {
  a: ActivityRow; first: boolean; last: boolean; currency: string; readOnly: boolean; canDelete: boolean; busy: boolean;
  onToggle: () => void; onEdit: () => void; onDelete: () => void; onMove: (by: -1 | 1) => void;
}
function ActivityRowView({ a, first, last, currency, readOnly, canDelete, busy, onToggle, onEdit, onDelete, onMove }: RowProps) {
  const { colors } = useTheme();
  const time = timeRangeText(a, formatTime12);
  const IconBtn = ({ id, label, rot, disabled, onPress }: { id: string; label: string; rot: string; disabled: boolean; onPress: () => void }) => (
    <Pressable testID={id} role="button" aria-label={label} disabled={disabled} onPress={onPress} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.35 : 1 }}>
      <View style={{ transform: [{ rotate: rot }] }}><Icon name="chevron" color={colors.textPrimary} size={22} /></View>
    </Pressable>
  );
  return (
    <View testID={`activity-${a.id}`} style={{ flexDirection: 'row', gap: spacing.sm + 2 }}>
      <View style={{ alignItems: 'center', width: 28 }}>
        <Pressable
          testID={`activity-toggle-${a.id}`} role="checkbox" aria-checked={a.completed} aria-label={`${a.completed ? 'Mark not done' : 'Mark done'}: ${a.title}`} disabled={readOnly || busy} onPress={onToggle}
          style={{ width: 28, height: 28, marginTop: 10, borderRadius: 14, borderWidth: 2, borderColor: colors.primaryText, backgroundColor: a.completed ? colors.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}
        >
          {a.completed && <Icon name="check" color={colors.onPrimary} size={20} />}
        </Pressable>
        {!last && <View style={{ flex: 1, width: 2, backgroundColor: colors.border, marginTop: 4 }} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, paddingVertical: spacing.sm, paddingBottom: spacing.md, gap: 3 }}>
        {time !== '' && <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }} testID={`activity-time-${a.id}`}>{time}</AppText>}
        <AppText variant="subheading" testID={`activity-title-${a.id}`} style={a.completed ? { textDecorationLine: 'line-through', opacity: 0.7 } : undefined}>{a.title}</AppText>
        {a.location && <AppText variant="small" tone="secondary" testID={`activity-location-${a.id}`}>{a.location}</AppText>}
        {a.notes && <AppText variant="small" tone="secondary">{a.notes}</AppText>}
        {a.estimated_cost_minor !== null && a.estimated_cost_minor > 0 && <AppText variant="small" testID={`activity-cost-${a.id}`}>{`Est. ${formatMoney(a.estimated_cost_minor, currency)}`}</AppText>}
        {!readOnly && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs, marginTop: 2 }}>
            <Button testID={`activity-edit-${a.id}`} label="Edit" variant="secondary" size="sm" onPress={onEdit} disabled={busy} />
            {canDelete && <Button testID={`activity-delete-${a.id}`} label="Delete" variant="ghost" size="sm" onPress={onDelete} disabled={busy} />}
            <View style={{ flexDirection: 'row', marginLeft: 'auto' }}>
              <IconBtn id={`activity-up-${a.id}`} label={`Move up: ${a.title}`} rot="180deg" disabled={first || busy} onPress={() => onMove(-1)} />
              <IconBtn id={`activity-down-${a.id}`} label={`Move down: ${a.title}`} rot="0deg" disabled={last || busy} onPress={() => onMove(1)} />
            </View>
          </View>
        )}
      </View>
    </View>
  );
}
