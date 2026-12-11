import { Link, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { defaultTripCurrency, type DestinationPlace, type TripFormValues } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { Screen } from '../../../components/Screen';
import { useProfile } from '../../../features/profile/profileApi';
import { CurrencyPicker } from '../../../features/trips/CurrencyPicker';
import { TripFormFields } from '../../../features/trips/TripFormFields';
import { useCreateTrip } from '../../../features/trips/tripApi';
import { TripError } from '../../../features/trips/tripService';
import { spacing } from '../../../theme/tokens';

/** Create a trip. The person who creates it becomes its administrator. */
export default function NewTripScreen() {
  const router = useRouter();
  const wide = useWindowDimensions().width >= 760;
  const { data: profile } = useProfile();
  const create = useCreateTrip();
  // Guards against two taps landing before `create.isPending` has re-rendered the button
  // disabled: a ref updates immediately, a render does not.
  const submitting = useRef(false);

  const [name, setName] = useState('');
  const [destination, setDestination] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [description, setDescription] = useState('');
  const [budget, setBudget] = useState('');
  // Start from the currency chosen in the profile (INR for most people), but let them change it for this trip.
  const [currencyChoice, setCurrencyChoice] = useState<string | null>(null);
  const profileCurrency = defaultTripCurrency(profile?.preferredCurrency);
  const currency = defaultTripCurrency(profile?.preferredCurrency, currencyChoice);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [place, setPlace] = useState<DestinationPlace | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // Set when the trip was created but the server could not store the chosen place yet (the form is then replaced by this notice, so it cannot be submitted twice).
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);

  // The six shared fields are drawn by <TripFormFields>; this maps each one back to its own state.
  const values: TripFormValues = { name, destination, startDate, endDate, description, budget };
  const setters: Record<keyof TripFormValues, (v: string) => void> = {
    name: setName, destination: setDestination, startDate: setStartDate, endDate: setEndDate, description: setDescription, budget: setBudget,
  };

  async function submit() {
    if (submitting.current) return; // ignore a second tap while saving
    submitting.current = true;
    setFieldErrors({});
    setFormError(null);
    try {
      const saved = await create.mutateAsync({ name, destination, startDate, endDate, description, budget, currency, ...(place ? { destinationAddress: place.address, destinationLat: place.lat, destinationLng: place.lng } : {}) });
      if (saved.placeNotice) setPlaceNotice(saved.placeNotice);
      else router.replace('/'); // back to Home, where the new trip now appears
    } catch (e) {
      if (e instanceof TripError) {
        setFieldErrors(e.fieldErrors ?? {});
        setFormError(e.fieldErrors ? null : e.message);
      } else {
        setFormError('Something went wrong. Please try again.');
      }
    } finally {
      submitting.current = false;
    }
  }

  if (placeNotice) {
    return (
      <Screen>
        <Banner kind="info" testID="place-notice">
          {placeNotice}
        </Banner>
        <Button testID="place-notice-continue" label="Continue" onPress={() => router.replace('/')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
        <Link href="/" accessibilityRole="link">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            ← Home
          </AppText>
        </Link>
        <AppText variant="title">New trip</AppText>
        <AppText tone="secondary">You will be the trip&apos;s administrator and can invite friends afterwards.</AppText>
      </View>

      <Card>
        {formError && (
          <Banner kind="error" testID="form-error">
            {formError}
          </Banner>
        )}
        <TripFormFields values={values} onChange={(field, value) => setters[field](value)} errors={fieldErrors} currency={currency} place={{ value: place, onChange: setPlace }} />
        <CurrencyPicker label="Trip currency" testID="trip-currency" value={currency} onChange={setCurrencyChoice} defaultCode={profileCurrency} helper="Defaults to your Profile currency. Amounts in this trip all use it." />
        {fieldErrors.currency && (
          <AppText variant="small" tone="error">
            {fieldErrors.currency}
          </AppText>
        )}
        <View style={wide ? { flexDirection: 'row', justifyContent: 'flex-end' } : undefined}>
          <View style={wide ? { minWidth: 200 } : undefined}>
  <Button testID="create-trip-submit" label="Create trip" onPress={submit} loading={create.isPending} />
          </View>
        </View>
      </Card>
    </Screen>
  );
}
