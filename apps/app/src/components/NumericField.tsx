import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { filterNumericInput, type NumericKind } from '@tripmate/core';
import { fontFamily } from '../theme/fonts';
import { radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { AppText } from './AppText';
import { StatusGlyph } from './Banner';
import { TextField } from './TextField';
import { reportFieldBlur, reportFieldFocus } from '../lib/keyboardNav';

interface Props {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  /** money: digits and one point, two decimals. percent: the same, 0 to 100. shares: whole numbers only. */
  kind: NumericKind;
  error?: string | undefined;
  helper?: string | undefined;
  placeholder?: string | undefined;
  testID?: string;
  /** A large entry style for the main amount: currency symbol before the figure, tabular numerals. */
  large?: boolean;
  /** The symbol or code shown before a large amount. */
  prefix?: string;
}

/**
 * A number box that only ever holds text a number can be made from. Every change (keys, paste, drop, autofill) goes through the shared
 * filter in the core package, so desktop, phone and pasted input behave the same. The phone keyboard hint (decimal pad or number pad)
 * is only a convenience: the filter, not the keyboard, decides what is accepted. Save-time checks still run again on the text.
 */
export function NumericField({ kind, onChangeText, value, large = false, prefix, ...rest }: Props) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const change = (next: string) => onChangeText(filterNumericInput(kind, value, next));
  if (!large) {
    return (
      <TextField
        {...rest}
        value={value}
        onChangeText={change}
        autoCapitalize="none"
        keyboardType={kind === 'shares' ? 'number-pad' : 'decimal-pad'}
        inputMode={kind === 'shares' ? 'numeric' : 'decimal'}
      />
    );
  }
  const { label, error, helper, placeholder, testID } = rest;
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: 64,
          paddingHorizontal: spacing.md,
          gap: spacing.sm,
          borderRadius: radius.md,
          borderWidth: error || focused ? 2 : 1,
          borderColor: error ? colors.statusError : focused ? colors.primaryText : colors.border,
          backgroundColor: colors.surface,
        }}
      >
        {prefix ? (
          <AppText style={{ fontSize: 28, fontWeight: '600' }} tone="secondary">
            {prefix}
          </AppText>
        ) : null}
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          value={value}
          onChangeText={change}
          placeholder={placeholder}
          placeholderTextColor={colors.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="decimal-pad"
          inputMode="decimal"
          onFocus={() => {
            setFocused(true);
            reportFieldFocus();
          }}
          onBlur={() => {
            setFocused(false);
            reportFieldBlur();
          }}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 60,
            color: colors.textPrimary,
            fontSize: 28,
            fontWeight: '600',
            fontFamily: fontFamily.body,
            fontVariant: ['tabular-nums'],
            ...({ outlineStyle: 'none' } as object),
          }}
        />
      </View>
      {error ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs + 2 }} aria-live="polite">
          <View style={{ paddingTop: 1 }}>
            <StatusGlyph kind="error" color={colors.statusErrorOnSurface} size={16} />
          </View>
          <AppText variant="small" tone="error" style={{ flex: 1 }}>
            {error}
          </AppText>
        </View>
      ) : helper ? (
        <AppText variant="small" tone="secondary">
          {helper}
        </AppText>
      ) : null}
    </View>
  );
}
