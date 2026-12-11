import { TRIP_DESCRIPTION_MAX, currencySymbol, parseDateInput, type DestinationPlace, type TripFormValues } from '@tripmate/core';
import type React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { spacing } from '../../theme/tokens';
import { AppText } from '../../components/AppText';
import { TextField } from '../../components/TextField';
import { PlaceField } from '../places/PlaceField';
import { DateField } from './DateField';

interface Props {
  values: TripFormValues;
  onChange: (field: keyof TripFormValues, value: string) => void;
  errors: Record<string, string>;
  /** Shown in the budget hint ("in INR"). */
  currency: string;
  /** The destination's chosen place (address and coordinates); omit to keep the destination a plain text field. */
  place?: { value: DestinationPlace | null; onChange: (place: DestinationPlace | null) => void };
}

/**
 * The six trip fields shared by the Create and Edit screens: name, destination,
 * start date, end date, description and budget. Currency is handled by each
 * screen (chosen when creating, fixed when editing). Rendered as a fragment so
 * the surrounding card lays them out exactly as before.
 */
export function TripFormFields({ values, onChange, errors, currency, place }: Props) {
  // The real dates currently typed, if any. They steer the calendars: the end date's calendar opens on the
  // start date's month and will not offer earlier days; the start date's calendar opens on the end date's month.
  const startIso = parseDateInput(values.startDate);
  const endIso = parseDateInput(values.endDate);
  const wide = useWindowDimensions().width >= 760;
  // On a wide screen related fields sit side by side; on a phone they stack as before. (A plain function, not a
  // component, so inputs keep focus while typing.)
  const pair = (left: React.ReactNode, right: React.ReactNode) => (
    <View style={wide ? { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' } : { gap: spacing.sm + 4 }}>
      <View style={wide ? { flex: 1 } : undefined}>{left}</View>
      <View style={wide ? { flex: 1 } : undefined}>{right}</View>
    </View>
  );
  return (
    <>
      {pair(
        <TextField
          testID="trip-name"
          label="Trip name"
          value={values.name}
          onChangeText={(v) => onChange('name', v)}
          error={errors.name}
          placeholder="Goa Trip 2026"
          autoCapitalize="words"
          returnKeyType="next"
          maxLength={120}
        />,
        <PlaceField
          testID="trip-destination"
          label="Destination"
          value={values.destination}
          onChangeText={(v) => onChange('destination', v)}
          place={place?.value ?? null}
          onPlaceChange={(p) => place?.onChange(p)}
          error={errors.destination}
          placeholder="Goa, India"
          maxLength={120}
        />,
      )}
      {/* Dates: typed (slashes inserted automatically, digits only) or chosen from a calendar. Both write to the same text. */}
      {pair(
        <DateField
          testID="trip-start"
          label="Start date"
          value={values.startDate}
          onChangeText={(v) => onChange('startDate', v)}
          error={errors.startDate}
          helper="Day / month / year"
          placeholder="27/12/2026"
          initialViewIso={endIso}
        />,
        <DateField
          testID="trip-end"
          label="End date"
          value={values.endDate}
          onChangeText={(v) => onChange('endDate', v)}
          error={errors.endDate}
          placeholder="30/12/2026"
          minIso={startIso}
          initialViewIso={startIso}
        />,
      )}
      <TextField
        testID="trip-description"
        label="Description (optional)"
        value={values.description}
        onChangeText={(v) => onChange('description', v)}
        error={errors.description}
        multiline
        maxLength={TRIP_DESCRIPTION_MAX + 50}
      />
      <TextField
        testID="trip-budget"
        label="Estimated budget (optional)"
        value={values.budget}
        onChangeText={(v) => onChange('budget', v)}
        error={errors.budget}
        helper={`For the whole group, in ${currency}. For example 60000.`}
        trailing={
          <AppText testID="trip-budget-symbol" tone="secondary" style={{ paddingHorizontal: spacing.md, fontWeight: '600' }}>
            {currencySymbol(currency)}
          </AppText>
        }
        placeholder="60000"
        autoCapitalize="none"
        keyboardType="numbers-and-punctuation"
      />
    </>
  );
}
