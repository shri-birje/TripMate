import { useRef, useState } from 'react';
import { View } from 'react-native';
import { leaveState, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { spacing } from '../../theme/tokens';
import { TripMemberError } from './tripMemberService';
import { useLeaveTrip } from './tripMemberApi';

/** Leave trip, shown under About. The rules (who may leave, the sole-administrator block) are exactly those of the People card; the database enforces them. */
export function LeaveTripSection({ details, userId, onLeft }: { details: TripDetails; userId: string | null; onLeft: () => void }) {
  const { trip } = details;
  const leave = useLeaveTrip(trip.id);
  const leaving = leaveState(details, userId);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    leave.mutate(
      { tripId: trip.id },
      {
        onSuccess: () => {
          submitting.current = false;
          onLeft();
        },
        onError: (e: TripMemberError) => {
          submitting.current = false;
          setError(e.message);
        },
      },
    );
  }

  if (!leaving.canLeave && leaving.reason !== 'sole_admin') return null;
  return (
    <View style={{ gap: spacing.sm }} testID="leave-section">
      {leaving.canLeave ? (
        <Button testID="leave-trip" label="Leave trip" variant="secondary" disabled={leave.isPending} onPress={() => { setError(null); setOpen(true); }} />
      ) : (
        <View style={{ gap: spacing.xs }}>
          <Button testID="leave-trip" label="Leave trip" variant="secondary" disabled onPress={() => {}} />
          <AppText variant="small" tone="secondary" testID="leave-blocked">
            You are the only admin, so you cannot leave yet. Make someone else an admin first.
          </AppText>
        </View>
      )}
      <ConfirmDialog
        visible={open}
        title="Leave this trip?"
        message={`You will lose access to "${trip.name}" and it will leave your trips. Anything you paid or owe stays in the trip's history. To come back, an admin has to invite you again.`}
        confirmLabel="Leave trip"
        busy={leave.isPending}
        error={error}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      />
    </View>
  );
}
