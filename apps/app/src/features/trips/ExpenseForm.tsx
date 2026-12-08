import { useMemo, useRef, useState } from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import {
  bpToPercentText,
  expenseDateWindow,
  formToDraft,
  parseDateInput,
  payerGap,
  setParticipants,
  setSplitMethod,
  splitGap,
  splitPreview,
  toggleParticipant,
  togglePayer,
  type ExpenseCategory,
  type ExpenseDraft,
  type ExpenseFormValues,
  type SplitMethod,
  type TripDetails,
} from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { CheckRow } from '../../components/CheckRow';
import { Reveal } from '../../components/Reveal';
import { StatusGlyph } from '../../components/Banner';
import { SegmentedControl } from '../../components/SegmentedControl';
import { NumericField } from '../../components/NumericField';
import { TextField } from '../../components/TextField';
import { formatMoney } from '../../lib/format';
import { spacing } from '../../theme/tokens';
import { CategoryPicker } from './CategoryPicker';
import { DateField } from './DateField';

interface Props {
  details: TripDetails;
  categories: readonly ExpenseCategory[];
  categoriesLoading: boolean;
  initial: ExpenseFormValues;
  submitLabel: string;
  busy: boolean;
  /** A message from the last save attempt (the database's answer in plain words). */
  error: string | null;
  /** When true (editing), Save stays off until something has changed. */
  requireChange?: boolean;
  /** A PRIVATE expense: only for the signed-in person, so it has no payers, split or sharers to choose. */
  personal?: boolean;
  onSubmit: (draft: ExpenseDraft) => void;
  onCancel: () => void;
}


/** The currency symbol for the big amount (falls back to the code). */
function currencySymbol(code: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? code;
  } catch {
    return code;
  }
}

/** An inline validation message: icon plus text, never colour alone. */
function InlineError({ children, testID }: { children: React.ReactNode; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs + 2 }} aria-live="polite">
      <View style={{ paddingTop: 1 }}>
        <StatusGlyph kind="error" color={colors.statusErrorOnSurface} size={16} />
      </View>
      <AppText variant="small" tone="error" testID={testID} style={{ flex: 1 }}>
        {children}
      </AppText>
    </View>
  );
}

/** A plain form section: a quiet hairline above, a heading, then the fields. No box around it. */
function Section({ children }: { children: React.ReactNode }) {
  const { colors } = useTheme();
  return <View style={{ gap: spacing.sm + 2, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }}>{children}</View>;
}

/**
 * The form for a shared, equally split expense (used to add and to edit).
 *
 * Split methods: equally, exact amounts, percentages, or shares. The person types only their own numbers for each method.
 *
 * WHAT THIS DOES NOT DO: decide money. It collects what was typed, checks it with the shared rules (formToDraft), and shows a
 * PREVIEW from the shared engine. The database derives, stores and balances the real amounts when you save, and the app never
 * sends a calculated share. Only CURRENT members can be chosen, as payers or as people who share. Former members are never offered.
 */
const METHODS: { value: SplitMethod; label: string }[] = [
  { value: 'equal', label: 'Equally' },
  { value: 'exact', label: 'Exact amounts' },
  { value: 'percentage', label: 'Percentages' },
  { value: 'shares', label: 'Shares' },
];
const METHOD_NOTE: Record<SplitMethod, string> = {
  equal: 'Everyone ticked below pays the same.',
  exact: 'Type exactly what each person owes. The amounts must add up to the total.',
  percentage: 'Type each person\'s share as a percentage, for example 33.33. They must add up to 100%.',
  shares: 'Type shares, for example 2 : 1 : 1. Each person pays in proportion to their shares.',
};
export function ExpenseForm({ details, categories, categoriesLoading, initial, submitLabel, busy, error, requireChange = false, personal = false, onSubmit, onCancel }: Props) {
  const { trip, members } = details;
  const [values, setValues] = useState<ExpenseFormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submitting = useRef(false); // stops two quick taps sending two saves

  const set = <K extends keyof ExpenseFormValues>(key: K, value: ExpenseFormValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const gap = payerGap(values);
  const payerIds = Object.keys(values.payerAmounts);
  const severalPayers = payerIds.length > 1;
  const tripStartIso = trip.startDate;
  // Any day from 365 days before the trip to 180 days after it (ADR-072): advance bookings and late charges are real expenses too.
  const window = expenseDateWindow(trip.startDate, trip.endDate);

  const split = splitGap(values);
  const preview = useMemo(() => splitPreview(values), [values]); // eslint-disable-line react-hooks/exhaustive-deps

  function submit() {
    if (submitting.current || busy) return;
    const checked = formToDraft(values, { tripStart: trip.startDate, tripEnd: trip.endDate, activeMemberIds: members.map((m) => m.id) });
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    submitting.current = true;
    try {
      onSubmit(checked.draft);
    } finally {
      // released on the next tick: the parent's mutation then reports busy
      setTimeout(() => { submitting.current = false; }, 0);
    }
  }

  const memberOrder = members.map((m) => m.id);
  const percentOf = (bp: number) => `${bpToPercentText(bp)}%`;

    const money = (minor: number) => formatMoney(minor, trip.currency);

  /** The live "still to assign" line for the typed split values. */
  function splitGapText(): string {
    if (split.method === 'exact') {
      if (split.remaining === null) return 'Enter the total amount first.';
      if (split.remaining > 0) return `${money(split.remaining)} of the total is still to assign.`;
      if (split.remaining < 0) return `${money(-split.remaining)} more than the total has been assigned.`;
      return split.incomplete ? 'Enter how much each person owes.' : 'The amounts add up to the total.';
    }
    if (split.method === 'percentage') {
      const rem = split.remaining ?? 0;
      if (rem > 0) return `${percentOf(rem)} is still to assign.`;
      if (rem < 0) return `${percentOf(-rem)} more than 100% has been assigned.`;
      return split.incomplete ? 'Enter each person\'s percentage.' : 'The percentages add up to 100%.';
    }
    return split.incomplete ? 'Enter each person\'s shares as a whole number.' : `${split.assigned} ${split.assigned === 1 ? 'share' : 'shares'} in total.`;
  }

  const wide = useWindowDimensions().width >= 960;
  const { colors } = useTheme();
  return (
    <View style={{ width: '100%', maxWidth: 1040, alignSelf: 'center' }}>
      <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: 'flex-start', gap: wide ? spacing.xl : spacing.md }}>
      <View style={{ flexGrow: wide ? 1 : 0, flexShrink: 1, flexBasis: wide ? 0 : 'auto', width: wide ? undefined : '100%', gap: spacing.md, minWidth: 0 }}>
      <Section>
        <AppText variant="heading">The expense</AppText>
        <TextField testID="expense-title" label="What was it for?" value={values.title} onChangeText={(v) => set('title', v)} error={errors.title} placeholder="Beach dinner" autoCapitalize="sentences" maxLength={120} />
        <NumericField
          kind="money"
          large
          prefix={currencySymbol(trip.currency)}
          testID="expense-amount"
          label={`Total amount (${trip.currency})`}
          value={values.amount}
          onChangeText={(v) => set('amount', v)}
          error={errors.amount}
          placeholder="1200"
        />
        <DateField
          testID="expense-date"
          label="Day"
          value={values.date}
          onChangeText={(v) => set('date', v)}
          error={errors.date}
          minIso={window?.from ?? trip.startDate}
          maxIso={window?.to ?? trip.endDate}
          limitTyping
          helper={`The trip runs ${trip.startDate.split('-').reverse().join('/')} to ${trip.endDate.split('-').reverse().join('/')}. Booked ahead or paid afterwards? Pick that day.`}
          placeholder="28/12/2026"
          initialViewIso={parseDateInput(values.date) ?? tripStartIso}
        />
        {categoriesLoading && categories.length === 0 ? (
          <View style={{ gap: spacing.xs }}>
            <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
              Category
            </AppText>
            <AppText variant="small" tone="secondary" testID="expense-categories-loading">
              Loading categories…
            </AppText>
          </View>
        ) : (
          <CategoryPicker label="Category" testID="expense-category" categories={categories} allowNone value={values.categoryKey ?? null} onChange={(v) => set('categoryKey', v)} />
        )}
        <TextField testID="expense-notes" label="Notes (optional)" value={values.notes} onChangeText={(v) => set('notes', v)} error={errors.notes} multiline maxLength={1000} />
      </Section>

      </View>
      <View style={{ flexGrow: wide ? 1 : 0, flexShrink: 1, flexBasis: wide ? 0 : 'auto', width: wide ? undefined : '100%', gap: spacing.md, minWidth: 0 }}>
      {!personal && (
      <Section>
        <AppText variant="heading">Who paid?</AppText>
        <AppText variant="small" tone="secondary">
          Choose one person, or several if the bill was split between payers.
        </AppText>
        {members.map((m) => {
          const paid = m.id in values.payerAmounts;
          return (
            <View key={m.id}>
              <CheckRow testID={`expense-payer-${m.id}`} label={m.displayName} note={m.isGuest ? 'Guest' : undefined} checked={paid} onToggle={() => setValues(togglePayer(values, m.id))} />
              {paid && severalPayers && (
                <NumericField
                  kind="money"
                  testID={`expense-payer-amount-${m.id}`}
                  label={`${m.displayName} paid (${trip.currency})`}
                  value={values.payerAmounts[m.id] ?? ''}
                  onChangeText={(v) => set('payerAmounts', { ...values.payerAmounts, [m.id]: v })}
                  placeholder="0"
                />
              )}
            </View>
          );
        })}
        {severalPayers && gap.remainingMinor !== null && (
          <AppText variant="small" tone={gap.remainingMinor === 0 && !gap.incomplete ? 'ok' : 'secondary'} testID="expense-payer-gap">
            {gap.remainingMinor === 0
              ? gap.incomplete
                ? 'Enter how much each person paid.'
                : 'What was paid adds up to the total.'
              : gap.remainingMinor > 0
                ? `${money(gap.remainingMinor)} of the total is still to assign.`
                : `${money(-gap.remainingMinor)} more than the total has been assigned.`}
          </AppText>
        )}
        {!severalPayers && payerIds.length === 1 && gap.totalMinor !== null && gap.totalMinor > 0 && (
          <AppText variant="small" tone="secondary" testID="expense-payer-single">
            {`${members.find((m) => m.id === payerIds[0])?.displayName ?? 'They'} paid the full ${money(gap.totalMinor)}.`}
          </AppText>
        )}
        {errors.payers && (
          <InlineError testID="expense-payers-error">{errors.payers}</InlineError>
        )}
      </Section>
      )}

      {!personal && (
      <Section>
        <AppText variant="heading">How is it split?</AppText>
        <SegmentedControl<SplitMethod> label="How is it split?" testIDPrefix="expense-method" options={METHODS} value={values.splitMethod} onChange={(m) => setValues(setSplitMethod(values, m))} />
        <AppText variant="small" tone="secondary" testID="expense-method-note">
          {METHOD_NOTE[values.splitMethod]}
        </AppText>
        <AppText variant="heading">Who shares it?</AppText>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <Button testID="expense-participants-all" label="Everyone" variant="secondary" onPress={() => setValues(setParticipants(values, memberOrder))} />
          </View>
          <View style={{ flex: 1 }}>
            <Button testID="expense-participants-none" label="Nobody" variant="secondary" onPress={() => setValues(setParticipants(values, []))} />
          </View>
        </View>
        {members.map((m) => {
          const sharing = values.participantIds.includes(m.id);
          return (
            <View key={m.id}>
              <CheckRow testID={`expense-participant-${m.id}`} label={m.displayName} note={m.isGuest ? 'Guest' : undefined} checked={sharing} onToggle={() => setValues(toggleParticipant(values, m.id, memberOrder))} />
              {sharing && values.splitMethod !== 'equal' && (
                <Reveal key={values.splitMethod}>
                <NumericField
                  kind={values.splitMethod === 'exact' ? 'money' : values.splitMethod === 'percentage' ? 'percent' : 'shares'}
                  testID={`expense-split-value-${m.id}`}
                  label={values.splitMethod === 'exact' ? `${m.displayName} owes (${trip.currency})` : values.splitMethod === 'percentage' ? `${m.displayName} (%)` : `${m.displayName} (shares)`}
                  value={values.splitValues[m.id] ?? ''}
                  onChangeText={(v) => set('splitValues', { ...values.splitValues, [m.id]: v })}
                  placeholder={values.splitMethod === 'shares' ? '1' : '0'}
                />
                </Reveal>
              )}
            </View>
          );
        })}
        {values.splitMethod !== 'equal' && values.participantIds.length > 0 && (
          <AppText variant="small" tone={split.remaining === 0 && !split.incomplete ? 'ok' : 'secondary'} testID="expense-split-gap">
            {splitGapText()}
          </AppText>
        )}
        {errors.split && (
          <InlineError testID="expense-split-error">{errors.split}</InlineError>
        )}
        {errors.participants && (
          <InlineError testID="expense-participants-error">{errors.participants}</InlineError>
        )}
      </Section>
      )}

      {!personal && preview && (
        <Section>
          <AppText variant="heading">How it splits</AppText>
          <AppText variant="small" tone="secondary" testID="expense-preview-note">
            A preview. The final amounts are worked out when you save.
          </AppText>
          <View testID="expense-preview">
            {members.filter((m) => preview.has(m.id)).map((m, i) => (
              <View key={m.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 44, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
                <AppText style={{ flex: 1 }}>{m.displayName}</AppText>
                <AppText testID={`expense-share-${m.id}`} style={{ fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                  {money(preview.get(m.id)!)}
                </AppText>
              </View>
            ))}
          </View>
        </Section>
      )}

      {errors.form && (
        <Banner kind="error" testID="expense-form-error">
          {errors.form}
        </Banner>
      )}
      {error && (
        <Banner kind="error" testID="expense-error">
          {error}
        </Banner>
      )}
      </View>
      </View>
      {/* The actions stay at the bottom of the visible page (sticky on the web), above the keyboard and the bottom bar. */}
      <View
        style={[
          { flexDirection: wide ? 'row-reverse' : 'column', gap: spacing.sm, paddingTop: spacing.sm, paddingBottom: spacing.sm, marginTop: spacing.md, backgroundColor: colors.background, borderTopWidth: 1, borderTopColor: colors.border },
          Platform.OS === 'web' ? ({ position: 'sticky', bottom: 0, zIndex: 5 } as object) : null,
        ]}
      >
        <View style={wide ? { minWidth: 180 } : undefined}>
          <Button testID="expense-save" label={submitLabel} loading={busy} disabled={requireChange && !dirty} onPress={submit} />
        </View>
        <View style={wide ? { minWidth: 120 } : undefined}>
          <Button testID="expense-cancel" label="Cancel" variant="secondary" disabled={busy} onPress={onCancel} />
        </View>
      </View>
    </View>
  );
}
