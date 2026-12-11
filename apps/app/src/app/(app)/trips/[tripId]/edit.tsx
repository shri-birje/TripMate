import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { CURRENCY_LOCKED_MESSAGE, isTripAdmin, tripToFormValues, type DestinationPlace, type Trip, type TripDetails, type TripFormValues } from '@tripmate/core';
import { AppText } from '../../../../components/AppText';
import { Banner } from '../../../../components/Banner';
import { Button } from '../../../../components/Button';
import { Card } from '../../../../components/Card';
import { Screen } from '../../../../components/Screen';
import { useUserId } from '../../../../features/auth/AuthProvider';
import { CurrencyPicker } from '../../../../features/trips/CurrencyPicker';
import { TripFormFields } from '../../../../features/trips/TripFormFields';
import { useTripDetails } from '../../../../features/trips/tripDetailsApi';
import { useUpdateTrip } from '../../../../features/trips/tripEditApi';
import { TripEditError } from '../../../../features/trips/tripEditService';
import { spacing } from '../../../../theme/tokens';
import { CardSkeleton } from '../../../../components/skeletons';

/** The trip's stored destination place, or null when its destination was free-typed. */
function placeOf(t: Trip): DestinationPlace | null {
  return t.destinationLat !== null && t.destinationLng !== null ? { address: t.destinationAddress, lat: t.destinationLat, lng: t.destinationLng } : null;
}

/**
 * Edit a trip (administrators only; archived trips are read-only).
 *
 * The screen hides the form from people who are not administrators, but that is a convenience:
 * the database refuses the change unless the caller is an active administrator.
 *
 * CONCURRENCY: the form remembers the version of the trip it STARTED from. If someone else
 * changed the trip in the meantime the database refuses the save (nothing is overwritten)
 * and offers "Reload latest".
 */
export default function EditTripScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  const router = useRouter();
  const { data, error, isPending, refetch, isFetching } = useTripDetails(tripId);

  return (
    <Screen>
      <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
        <Link href={`/trips/${tripId}`} accessibilityRole="link" testID="edit-back">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            ← Back to trip
          </AppText>
        </Link>
        <AppText variant="title">Edit trip</AppText>
      </View>

      {isPending && (
        <CardSkeleton testID="edit-loading" label="Loading the trip" lines={5} />
      )}

      {error && !data && error.kind === 'unavailable' && (
        <Card>
          <AppText variant="heading" testID="trip-unavailable-title">
            Trip not available
          </AppText>
          <AppText testID="trip-unavailable">{error.message}</AppText>
          <Button testID="trip-unavailable-home" label="Back to Home" onPress={() => router.replace('/')} />
        </Card>
      )}

      {error && !data && error.kind !== 'unavailable' && (
        <Card>
          <Banner kind="error" testID="trip-error">
            {error.message}
          </Banner>
          <Button testID="trip-retry" label="Try again" variant="secondary" onPress={() => void refetch()} loading={isFetching} />
        </Card>
      )}

      {data && <EditSection key={data.trip.id} details={data} refetchDetails={refetch} />}
    </Screen>
  );
}

function EditSection({ details, refetchDetails }: { details: TripDetails; refetchDetails: () => Promise<{ data?: TripDetails }> }) {
  const { trip } = details;
  const router = useRouter();
  const wide = useWindowDimensions().width >= 760;
  const userId = useUserId();
  const update = useUpdateTrip(trip.id);
  // Guards against two taps landing before `update.isPending` has re-rendered the button
  // disabled: a ref updates immediately, a render does not.
  const submitting = useRef(false);

  // What the person started from: the form's initial text AND the version it came from.
  const [base, setBase] = useState(() => ({ version: trip.version, values: tripToFormValues(trip) }));
  const [values, setValues] = useState<TripFormValues>(base.values);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  // Set when the changes were saved but the server could not store the chosen place yet (the form is replaced by this notice: it must not be saved twice).
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);
  // The chosen destination place (null = free-typed). Editing the destination text clears it until a suggestion is chosen again.
  const [placeBase, setPlaceBase] = useState<DestinationPlace | null>(() => placeOf(trip));
  const [place, setPlace] = useState<DestinationPlace | null>(placeBase);

  const placeChanged = JSON.stringify(place) !== JSON.stringify(placeBase);
  const dirty = JSON.stringify(values) !== JSON.stringify(base.values) || placeChanged;
  const backToTrip = () => router.replace(`/trips/${trip.id}`);

  if (trip.status === 'archived') {
    return (
      <Card>
        <Banner kind="info" testID="edit-archived">
          This trip is archived. Restore it from the trip page to make changes.
        </Banner>
        <Button testID="edit-archived-back" label="Back to trip" variant="secondary" onPress={backToTrip} />
      </Card>
    );
  }

  if (!isTripAdmin(details, userId)) {
    return (
      <Card>
        <Banner kind="info" testID="edit-not-admin">
          Only trip admins can edit this trip.
        </Banner>
        <Button testID="edit-not-admin-back" label="Back to trip" variant="secondary" onPress={backToTrip} />
      </Card>
    );
  }

  async function save() {
    if (submitting.current || !dirty) return; // ignore a second tap while saving
    submitting.current = true;
    setFieldErrors({});
    setFormError(null);
    setConflict(false);
    try {
      const saved = await update.mutateAsync({ tripId: trip.id, expectedVersion: base.version, currency: trip.currency, form: values, ...(placeChanged ? { place } : {}) });
      if (saved.placeNotice) setPlaceNotice(saved.placeNotice);
      else backToTrip(); // the trip page shows the new details
    } catch (e) {
      if (e instanceof TripEditError) {
        setFieldErrors(e.fieldErrors ?? {});
        setFormError(e.fieldErrors ? null : e.message);
        setConflict(e.kind === 'conflict');
      } else {
        setFormError('Something went wrong. Please try again.');
      }
    } finally {
      submitting.current = false;
    }
  }

  /** Throws away what was typed and starts again from the latest saved version of the trip. */
  async function reloadLatest() {
    const result = await refetchDetails();
    const latest = result.data;
    if (!latest) return;
    const fresh = { version: latest.trip.version, values: tripToFormValues(latest.trip) };
    setBase(fresh);
    setValues(fresh.values);
    setPlaceBase(placeOf(latest.trip));
    setPlace(placeOf(latest.trip));
    setFieldErrors({});
    setFormError(null);
    setConflict(false);
  }

  if (placeNotice) {
    return (
      <Card>
        <Banner kind="info" testID="place-notice">
          {placeNotice}
        </Banner>
        <Button testID="place-notice-continue" label="Continue" onPress={backToTrip} />
      </Card>
    );
  }

  return (
    <Card>
      {formError && (
        <Banner kind="error" testID="form-error">
          {formError}
        </Banner>
      )}
      {conflict && <Button testID="edit-reload" label="Reload latest" variant="secondary" onPress={() => void reloadLatest()} />}
      <TripFormFields
        values={values}
        onChange={(field, value) => setValues((v) => ({ ...v, [field]: value }))}
        errors={fieldErrors}
        currency={trip.currency}
        place={{ value: place, onChange: setPlace }}
      />
      {/* Locked: update_trip cannot change a currency and a table trigger refuses it (docs/CURRENCY_PROPOSAL.md). */}
      <CurrencyPicker label="Trip currency" testID="edit-currency" value={trip.currency} onChange={() => undefined} disabled helper={CURRENCY_LOCKED_MESSAGE} />
      <View style={wide ? { flexDirection: 'row-reverse', gap: spacing.sm, justifyContent: 'flex-start' } : { gap: spacing.sm }}>
        <View style={wide ? { minWidth: 180 } : undefined}>
  <Button testID="edit-save" label="Save changes" onPress={() => void save()} loading={update.isPending} disabled={!dirty} />
        </View>
        <View style={wide ? { minWidth: 140 } : undefined}>
  <Button testID="edit-cancel" label="Cancel" variant="secondary" onPress={backToTrip} />
        </View>
      </View>
    </Card>
  );
}
