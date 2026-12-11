import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { SurfaceContext } from '../../components/Surface';
import { TextField } from '../../components/TextField';
import { useToast } from '../../components/Toast';
import { radius, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { useDeleteTrip, useDeletionEligibility } from './tripDeletionApi';
import { deletionAdvice, deletionWarning, nameMatches } from './tripDeletionService';

/**
 * "Delete trip", in the trip-management row next to Archive. The database decides whether a trip may be deleted (migration #30); this explains the
 * answer. Red is used only for the final destructive button. Cancel is the first, default choice. Never on the Home card.
 *
 *   loading     asking the database
 *   blocked     the reasons in plain words, and Archive trip where that is the right alternative
 *   eligible    an empty trip: a simple confirmation. A trip with data: the exact trip name must be typed.
 */
export function DeleteTripSection({ trip, isAdmin, onArchive }: { trip: Trip; isAdmin: boolean; onArchive: () => void }) {
  const [open, setOpen] = useState(false);
  if (!isAdmin) return null;
  return (
    <>
      <Pressable
        testID="trip-delete"
        role="button"
        aria-label="Delete trip"
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({ minHeight: 40, paddingHorizontal: spacing.md, justifyContent: 'center', borderRadius: radius.md, opacity: pressed ? 0.7 : 1 })}
      >
        <DeleteLabel />
      </Pressable>
      {open && <DeleteTripDialog trip={trip} onClose={() => setOpen(false)} onArchive={() => { setOpen(false); onArchive(); }} />}
    </>
  );
}

function DeleteLabel() {
  const { colors } = useTheme();
  return <AppText style={{ color: colors.statusErrorOnSurface, fontWeight: '600' }}>Delete trip</AppText>;
}

function DeleteTripDialog({ trip, onClose, onArchive }: { trip: Trip; onClose: () => void; onArchive: () => void }) {
  const { colors, scheme } = useTheme();
  const router = useRouter();
  const toast = useToast();
  const eligibility = useDeletionEligibility(trip.id, true);
  const del = useDeleteTrip();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false); // a ref updates at once; two quick taps cannot both pass
  const archived = trip.status === 'archived';
  const e = eligibility.data;
  const needsName = e?.hasData === true;
  const canDelete = !!e && e.eligible && (!needsName || nameMatches(typed, trip.name));
  const busy = del.isPending;

  function submit() {
    if (!canDelete || submitting.current) return;
    submitting.current = true;
    setError(null);
    del.mutate(
      { tripId: trip.id, confirmName: needsName ? typed.trim() : null },
      {
        onSuccess: () => {
          toast.show('Trip deleted.');
          onClose();
          router.replace('/');
        },
        onError: (err) => {
          submitting.current = false;
          if (err.kind === 'not_deletable' || err.kind === 'not_owner') void eligibility.refetch(); // the situation changed: show the new reasons
          setError(err.message);
        },
      },
    );
  }

  const close = busy ? () => {} : onClose;
  const advice = e && !e.eligible ? deletionAdvice(e, { archived, isAdmin: true }) : null;
  const redBg = colors.statusError;
  const redText = scheme === 'dark' ? '#2A1210' : '#FFFFFF';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <SurfaceContext.Provider value="surface">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg }}>
          <View testID="delete-dialog" role="alertdialog" aria-modal aria-label="Delete trip" style={{ width: '100%', maxWidth: 440, gap: spacing.md, padding: spacing.lg, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
            <AppText variant="heading" testID="delete-title">{e?.eligible ? 'Delete this trip?' : eligibility.isPending ? 'Delete this trip?' : 'Delete trip'}</AppText>

            {eligibility.isPending && (
              <View testID="delete-loading" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <ActivityIndicator color={colors.primaryText} />
                <AppText tone="secondary">Checking whether this trip can be deleted…</AppText>
              </View>
            )}

            {eligibility.isError && (
              <>
                <Banner kind="error" testID="delete-error">{eligibility.error.kind === 'unavailable' ? eligibility.error.message : "We couldn't check this trip. Check your connection and try again."}</Banner>
                {eligibility.error.kind !== 'unavailable' && <Button testID="delete-retry" label="Try again" variant="secondary" onPress={() => void eligibility.refetch()} />}
              </>
            )}

            {e && e.eligible && (
              <>
                <AppText testID="delete-message">{deletionWarning(trip.name, e)}</AppText>
                {needsName && (
                  <TextField testID="delete-name" label="Type the trip name to confirm" helper={trip.name} value={typed} onChangeText={setTyped} autoCapitalize="none" editable={!busy} />
                )}
              </>
            )}

            {advice && (
              <View testID="delete-blocked" style={{ gap: spacing.sm }}>
                <AppText testID="delete-blocked-title" style={{ fontWeight: '600' }}>This trip can’t be deleted</AppText>
                {advice.reasons.map((r) => (
                  <AppText key={r} tone="secondary" testID="delete-reason">{r}</AppText>
                ))}
              </View>
            )}

            {error && <Banner kind="error" testID="delete-submit-error">{error}</Banner>}

            <View style={{ gap: spacing.sm }}>
              {/* Cancel first and visually the safe choice; the destructive button comes last and is the only red thing */}
              <Button testID="delete-cancel" label={advice || eligibility.isError ? 'Close' : 'Cancel'} onPress={close} disabled={busy} />
              {advice?.offerArchive && <Button testID="delete-archive" label="Archive trip instead" variant="secondary" onPress={onArchive} disabled={busy} />}
              {e?.eligible && (
                <Pressable
                  testID="delete-confirm"
                  role="button"
                  aria-label="Delete trip"
                  aria-disabled={!canDelete || busy}
                  disabled={!canDelete || busy}
                  onPress={submit}
                  style={({ pressed }) => ({ minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.sm, backgroundColor: redBg, opacity: !canDelete && !busy ? 0.4 : pressed ? 0.85 : 1 })}
                >
                  {busy && <ActivityIndicator color={redText} />}
                  <AppText style={{ color: redText, fontWeight: '700' }}>Delete trip</AppText>
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </SurfaceContext.Provider>
    </Modal>
  );
}
