import { useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { groupByCategory, packingProgress, type PersonalPackingRow, type SharedPackingRow, type TripDetails } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { CheckRow } from '../../../components/CheckRow';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Icon } from '../../../components/Icon';
import { PackingSkeleton, LoadState } from '../../../components/skeletons';
import { TextField } from '../../../components/TextField';
import { breakpoints, radius, spacing } from '../../../theme/tokens';
import { useTheme } from '../../../theme/ThemeProvider';
import { useUserId } from '../../auth/AuthProvider';
import { MemberPicker, memberDirectory } from './MemberPicker';
import { StarterItems } from './StarterItems';
import { useDeleteItem, usePackingList, useSaveItem, useSetPacked } from './packingApi';
import { PackingError, type PackingScope } from './packingService';

type Item = PersonalPackingRow | SharedPackingRow;

export function ProgressBar({ packed, total, scope }: { packed: number; total: number; scope: PackingScope }) {
  const { colors } = useTheme();
  const pct = total === 0 ? 0 : Math.round((packed * 100) / total);
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText testID={`packing-progress-${scope}`} variant="subheading">
        {packed} of {total} packed
      </AppText>
      <View role="progressbar" aria-label="Packing progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ height: 8, borderRadius: radius.md, backgroundColor: colors.surface2, overflow: 'hidden' }}>
        <View style={{ width: `${pct}%`, height: 8, backgroundColor: colors.primary }} />
      </View>
    </View>
  );
}

/** Add / edit one item. Shared items also pick who brings it. */
function ItemEditor({ details, scope, item, onClose }: { details: TripDetails; scope: PackingScope; item: Item | null; onClose: () => void }) {
  const save = useSaveItem(details.trip.id, scope);
  const shared = item && 'version' in item ? item : null;
  const [name, setName] = useState(item?.name ?? '');
  const [quantity, setQuantity] = useState(item && item.quantity !== 1 ? String(item.quantity) : '');
  const [category, setCategory] = useState(item?.category ?? '');
  const [assignee, setAssignee] = useState(shared?.assigned_member_id ?? '');
  const isActive = (id: string) => details.members.some((m) => m.id === id);
  const formerSelected = assignee !== '' && !isActive(assignee);
  const fe = save.error?.fieldErrors ?? {};
  const submit = () =>
    save.mutate(
      { tripId: details.trip.id, scope, itemId: item?.id, expectedVersion: shared?.version, form: { name, quantity, category }, assignedMemberId: scope === 'shared' ? assignee || null : null },
      { onSuccess: onClose },
    );
  return (
    <Card testID={item ? `item-editor-${item.id}` : 'item-editor-new'}>
      <TextField testID="item-name" label="Item" value={name} onChangeText={setName} error={fe.name} maxLength={80} autoFocus={!item} onSubmitEditing={submit} returnKeyType="done" />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ width: 110 }}>
          <TextField testID="item-quantity" label="Quantity" value={quantity} onChangeText={setQuantity} error={fe.quantity} placeholder="1" keyboardType="number-pad" maxLength={3} />
        </View>
        <View style={{ flex: 1 }}>
          <TextField testID="item-category" label="Category (optional)" value={category} onChangeText={setCategory} error={fe.category} maxLength={40} placeholder="e.g. Clothing" />
        </View>
      </View>
      {scope === 'shared' && <MemberPicker label="Who brings it?" members={details.members} value={assignee} onChange={setAssignee} testIDPrefix="item-assign" formerSelected={formerSelected} />}
      {save.error && !save.error.fieldErrors && <Banner kind="error" testID="item-error">{save.error.message}</Banner>}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button testID="item-save" label={item ? 'Save' : 'Add item'} onPress={submit} loading={save.isPending} size="sm" />
        <Button testID="item-cancel" label="Cancel" variant="secondary" onPress={onClose} disabled={save.isPending} size="sm" />
      </View>
    </Card>
  );
}

function ItemRow({ details, item, readOnly, canDelete, onEdit, onDelete, onToggle }: { details: TripDetails; item: Item; readOnly: boolean; canDelete: boolean; onEdit: () => void; onDelete: () => void; onToggle: () => void }) {
  const dir = memberDirectory(details.members, details.formerMembers);
  const shared = 'version' in item ? item : null;
  let note: string | undefined;
  if (shared) {
    const m = shared.assigned_member_id ? dir.get(shared.assigned_member_id) : undefined;
    note = !shared.assigned_member_id ? 'Nobody yet' : m && m.status === 'active' ? `Brought by ${m.display_name}` : 'Brought by a former member';
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
      <View style={{ flex: 1 }}>
        <CheckRow testID={`item-toggle-${item.id}`} label={`${item.name}${item.quantity > 1 ? ` × ${item.quantity}` : ''}`} {...(note ? { note } : {})} checked={item.packed} onToggle={onToggle} disabled={readOnly} />
      </View>
      {!readOnly && (
        <>
          <Button testID={`item-edit-${item.id}`} label="Edit" variant="ghost" size="sm" onPress={onEdit} />
          {canDelete && <Button testID={`item-delete-${item.id}`} label="Delete" variant="ghost" size="sm" onPress={onDelete} />}
        </>
      )}
    </View>
  );
}

export function PackingList({ details, scope }: { details: TripDetails; scope: PackingScope }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const userId = useUserId();
  const tripId = details.trip.id;
  const archived = details.trip.status === 'archived';
  const list = usePackingList(tripId, scope);
  const toggle = useSetPacked(tripId, scope);
  const del = useDeleteItem(tripId, scope);
  const [adding, setAdding] = useState(false);
  const [starter, setStarter] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Item | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const me = details.members.find((m) => m.userId === userId);
  const isAdmin = me?.role === 'admin';
  const items: Item[] = list.data ?? [];
  const progress = packingProgress(items);
  const groups = groupByCategory(items);
  const showHeadings = groups.some((g) => g.category !== 'Other');
  const wide = width >= breakpoints.desktop;
  // Two equal columns sized from the measured list width, so the right column ends flush with the page.
  const [listWidth, setListWidth] = useState(0);
  const colWidth = wide && listWidth > 0 ? (listWidth - spacing.md) / 2 : undefined;
  const mine = scope === 'personal';

  return (
    <View style={{ gap: spacing.md }}>
      {scope === 'personal' ? (
        <View testID="packing-private-note" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Icon name="lock" color={colors.textSecondary} size={18} />
          <AppText tone="secondary">Only you can see this list</AppText>
        </View>
      ) : (
        <AppText tone="secondary" testID="packing-shared-note">Everyone on the trip can see this list. Give an item to someone so the group knows who is bringing it.</AppText>
      )}
      {archived && (
        <Banner kind="info" testID="packing-archived-note">
          This trip is archived, so the list is read-only.
        </Banner>
      )}
      {notice && <Banner kind="success" testID="packing-notice">{notice}</Banner>}
      {actionError && <Banner kind="error" testID="packing-action-error">{actionError}</Banner>}

      <LoadState
        pending={list.isPending}
        error={list.error && !list.data ? list.error.message : null}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
        testIDPrefix="packing"
        skeleton={<PackingSkeleton testID="packing-loading" />}
      >
        {items.length > 0 && (
          <Card>
            <ProgressBar packed={progress.packed} total={progress.total} scope={scope} />
          </Card>
        )}

        {!archived && !adding && !starter && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button testID="packing-add-open" label="Add item" onPress={() => { setAdding(true); setNotice(null); }} size="sm" />
            <Button testID="starter-open" label="Add starter items" variant="secondary" onPress={() => { setStarter(true); setNotice(null); }} size="sm" />
          </View>
        )}
        {adding && !archived && <ItemEditor details={details} scope={scope} item={null} onClose={() => setAdding(false)} />}
        {starter && !archived && (
          <StarterItems tripId={tripId} scope={scope} existing={items} onCancel={() => setStarter(false)} onDone={(n) => { setStarter(false); setNotice(n); }} />
        )}

        {items.length === 0 ? (
          <Card testID="packing-empty">
            <AppText variant="heading">{mine ? 'Nothing on your list yet' : 'Nothing on the shared list yet'}</AppText>
            <AppText tone="secondary">
              {archived ? 'No items were added before the trip was archived.' : mine ? 'Add what you need to take, or start from a ready-made list. It stays private to you.' : 'Add things the group needs, such as a first-aid kit or a speaker, and say who brings them.'}
            </AppText>
          </Card>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }} onLayout={(e) => setListWidth(e.nativeEvent.layout.width)}>
            {groups.map((g) => (
              <View key={g.category} testID={`packing-group-${g.category}`} style={{ gap: spacing.xs, width: colWidth ?? ('100%' as const) }}>
                <Card>
                  {showHeadings && (
                    <AppText variant="eyebrow" tone="secondary">
                      {g.category}
                    </AppText>
                  )}
                  {g.items.map((item) =>
                    editing === item.id ? (
                      <ItemEditor key={item.id} details={details} scope={scope} item={item} onClose={() => setEditing(null)} />
                    ) : (
                      <View key={item.id} testID={`item-${item.id}`}>
                        <ItemRow
                          details={details}
                          item={item}
                          readOnly={archived}
                          canDelete={scope === 'personal' || isAdmin || ('created_by' in item && item.created_by === userId)}
                          onEdit={() => { setEditing(item.id); setAdding(false); }}
                          onDelete={() => { setActionError(null); del.reset(); setToDelete(item); }}
                          onToggle={() => { setActionError(null); toggle.mutate({ itemId: item.id, packed: !item.packed }, { onError: (e: PackingError) => setActionError(e.message) }); }}
                        />
                      </View>
                    ),
                  )}
                </Card>
              </View>
            ))}
          </View>
        )}
      </LoadState>

      <ConfirmDialog
        visible={toDelete !== null}
        title="Delete this item?"
        message={toDelete ? `"${toDelete.name}" will be removed from the list.` : ''}
        confirmLabel="Delete"
        busy={del.isPending}
        error={del.error?.message ?? null}
        onCancel={() => setToDelete(null)}
        onConfirm={() => toDelete && del.mutate({ itemId: toDelete.id }, { onSuccess: () => setToDelete(null) })}
      />
    </View>
  );
}
