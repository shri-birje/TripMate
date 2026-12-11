import { useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, Text, TextInput, View, type TextInputProps } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { fontSize, radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { Icon } from './Icon';
import { AppText } from './AppText';
import { StatusGlyph } from './Banner';
import { useSurface } from './Surface';
import { reportFieldBlur, reportFieldFocus } from '../lib/keyboardNav';

interface Props
  extends Pick<
    TextInputProps,
    | 'value'
    | 'onChangeText'
    | 'keyboardType'
    | 'autoCapitalize'
    | 'autoComplete'
    | 'textContentType'
    | 'returnKeyType'
    | 'onSubmitEditing'
    | 'editable'
    | 'maxLength'
    | 'multiline'
    | 'selection'
    | 'onSelectionChange'
    | 'inputMode'
    | 'autoFocus'
    | 'onKeyPress'
  > {
  /** Lets a screen focus the field itself (for example Search, which must open the keyboard at once). */
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  label: string;
  /** Optional button or icon shown inside the field, after the text (for example a calendar button). */
  trailing?: ReactNode;
  error?: string | undefined;
  helper?: string | undefined;
  placeholder?: string | undefined;
  /** Password field: hides the text and adds a Show/Hide button. */
  secret?: boolean;
  testID?: string;
  /** Called when the field loses focus (after the field's own focus-ring handling). */
  onBlurField?: () => void;
}

export function TextField({ label, error, helper, placeholder, secret = false, testID, trailing, inputRef, onBlurField, ...input }: Props) {
  const { colors } = useTheme();
  const [revealed, setRevealed] = useState(false);
  const [focused, setFocused] = useState(false);
  const onSurface = useSurface() === 'surface';

  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'stretch',
          overflow: 'hidden', // nothing, text or the show/hide control, can be drawn across the border
          minHeight: 48,
          borderRadius: radius.md,
          // Flat tonal field: no outline, except a clear error ring (an error must not rely on text alone).
          borderWidth: error || focused ? 2 : 1,
          borderColor: error ? colors.statusError : focused ? colors.primaryText : colors.border,
          backgroundColor: input.editable === false ? colors.surface2 : onSurface ? colors.background : colors.surface,
          opacity: input.editable === false ? 0.6 : 1,
        }}
      >
        <TextInput
          {...input}
          ref={inputRef}
          testID={testID}
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={onSurface ? colors.textSecondaryOnSurface : colors.textSecondary}
          secureTextEntry={secret && !revealed}
          autoCorrect={false}
          onFocus={() => {
            setFocused(true);
            reportFieldFocus();
          }}
          onBlur={() => {
            setFocused(false);
            reportFieldBlur();
            onBlurField?.();
          }}
          style={{
            flex: 1,
            flexShrink: 1,
            minWidth: 0, // lets the field shrink inside its box instead of pushing the control out (web and Android Chrome)
            minHeight: input.multiline ? 96 : 46,
            paddingHorizontal: spacing.md,
            paddingVertical: input.multiline ? spacing.sm : 0,
            textAlignVertical: input.multiline ? 'top' : 'center',
            color: colors.textPrimary,
            fontSize: fontSize.body,
            fontFamily: fontFamily.body,
            // the focus ring is drawn on the field around the input, so the browser's own outline is switched off
            ...({ outlineStyle: 'none' } as object),
          }}
        />
        {trailing}
        {secret && (
          <Pressable
            onPress={() => setRevealed((v) => !v)}
            role="button"
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
            hitSlop={6}
            style={({ pressed }) => ({ flexShrink: 0, width: 48, minHeight: 46, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
          >
            <Icon name={revealed ? 'eyeOff' : 'eye'} color={colors.textSecondaryOnSurface} size={22} />
          </Pressable>
        )}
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
