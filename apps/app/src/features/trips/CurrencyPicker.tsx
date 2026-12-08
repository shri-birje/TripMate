import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { currencyInfo, currencyLabel, searchCurrencies } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SurfaceContext } from '../../components/Surface';
import { TextField } from '../../components/TextField';
import { focusRing } from '../../components/focusRing';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { usesBottomSheet } from './categoryGrid';

interface Props {
  label: string;
  /** The chosen ISO code. */
  value: string;
  onChange: (code: string) => void;
  /** Listed first and marked "Default" (the Profile preference when picking for a trip). */
  defaultCode?: string;
  /** Shows the value but cannot be opened. */
  disabled?: boolean;
  helper?: string;
  /** Field testID; rows are `${testID}-${CODE}`, plus `-search`, `-sheet`, `-cancel`, `-backdrop`, `-empty`. */
  testID: string;
}

type Focusable = { focus?: () => void };
type WebKeyEvent = { key: string; preventDefault: () => void };

/**
 * One searchable currency field for Profile, Create Trip and Edit Trip. A bottom sheet on a phone, a centred panel on a
 * wide screen. Search matches name, code and symbol. Arrow keys move through the rows, Enter chooses, Escape or Cancel
 * closes; focus starts in the search box and returns to the field afterwards.
 */
export function CurrencyPicker({ label, value, onChange, defaultCode, disabled = false, helper, testID }: Props) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const sheet = usesBottomSheet(width);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const trigger = useRef<Focusable | null>(null);
  const search = useRef<Focusable | null>(null);
  const rows = useRef<(Focusable | null)[]>([]);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);

  const found = searchCurrencies(query, defaultCode);
  const info = currencyInfo(value);
  const shown = info ? currencyLabel(info) : value;

  const show = () => {
    setQuery('');
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setTimeout(() => trigger.current?.focus?.(), 0); // focus returns to the field
  };
  const choose = (code: string) => {
    onChange(code);
    close();
  };
  useEffect(() => {
    if (!open || Platform.OS !== 'web') return; // on a phone the keyboard stays down until the search box is tapped
    const t = setTimeout(() => search.current?.focus?.(), 60);
    return () => clearTimeout(t);
  }, [open]);

  const onKeyDown = (e: WebKeyEvent) => {
    if (typeof document === 'undefined') return; // arrow-key navigation is web-only
    const at = rows.current.findIndex((r) => r === (typeof document !== 'undefined' ? (document.activeElement as unknown) : null));
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      rows.current[Math.min(found.length - 1, at + 1)]?.focus?.();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (at <= 0) search.current?.focus?.();
      else rows.current[at - 1]?.focus?.();
    }
  };

  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <Pressable
        ref={trigger as never}
        testID={testID}
        role="button"
        disabled={disabled}
        aria-disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={disabled ? `${label}: ${shown}` : `${label}: ${shown}. Change`}
        onPress={show}
        style={({ focused, pressed }: { focused?: boolean; pressed: boolean }) => ({
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: colors.border,
          opacity: disabled ? 0.7 : 1,
          backgroundColor: disabled ? colors.surface2 : pressed ? colors.surface2 : colors.surface,
          ...focusRing(focused, colors.primary),
        })}
      >
        <AppText testID={`${testID}-value`} style={{ flex: 1, minWidth: 0, fontWeight: '600' }} numberOfLines={1}>
          {shown}
        </AppText>
        {!disabled && (
          <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
            <Icon name="chevron" color={colors.textSecondary} size={18} />
          </View>
        )}
      </Pressable>
      {helper ? (
        <AppText variant="small" tone="secondary" testID={`${testID}-helper`}>
          {helper}
        </AppText>
      ) : null}

      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <SurfaceContext.Provider value="surface">
          <KeyboardAvoidingView
            behavior={Platform.OS === 'web' ? undefined : 'padding'}
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: sheet ? 'flex-end' : 'center', alignItems: 'center', padding: sheet ? 0 : spacing.lg }}
          >
            <Pressable testID={`${testID}-backdrop`} aria-hidden tabIndex={-1} onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
            <View
              testID={`${testID}-sheet`}
              role="dialog"
              aria-modal
              aria-label={`Choose ${label.toLowerCase()}`}
              {...({ onKeyDown } as object)}
              style={{
                width: '100%',
                maxWidth: sheet ? undefined : 460,
                height: sheet ? '80%' : undefined,
                maxHeight: '88%',
                padding: spacing.md,
                paddingBottom: spacing.md + (sheet ? insets.bottom : 0),
                gap: spacing.md,
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: colors.border,
                borderTopLeftRadius: radius.lg,
                borderTopRightRadius: radius.lg,
                borderBottomLeftRadius: sheet ? 0 : radius.lg,
                borderBottomRightRadius: sheet ? 0 : radius.lg,
              }}
            >
              <AppText variant="heading">{`Choose ${label.toLowerCase()}`}</AppText>
              <TextField
                testID={`${testID}-search`}
                label="Search currency"
                placeholder="Name, code or symbol"
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                returnKeyType="search"
                onSubmitEditing={() => found[0] && choose(found[0].code)}
                inputRef={search as never}
              />
              <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
                <View testID={`${testID}-options`} role="radiogroup" aria-label={label} style={{ gap: spacing.xs }}>
                  {found.length === 0 && (
                    <AppText testID={`${testID}-empty`} tone="secondary" aria-live="polite">
                      No currency matches your search.
                    </AppText>
                  )}
                  {found.map((c, i) => {
                    const selected = c.code === value;
                    return (
                      <Pressable
                        key={c.code}
                        ref={((el: Focusable | null) => {
                          rows.current[i] = el;
                        }) as never}
                        testID={`${testID}-${c.code}`}
                        role="radio"
                        aria-label={`${currencyLabel(c)}${c.code === defaultCode ? ', default' : ''}`}
                        aria-checked={selected}
                        onPress={() => choose(c.code)}
                        onFocus={() => setFocusedIdx(i)}
                        onBlur={() => setFocusedIdx((f) => (f === i ? null : f))}
                        style={{
                          minHeight: 48,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: spacing.sm,
                          paddingHorizontal: spacing.md,
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: selected ? colors.primary : colors.border,
                          backgroundColor: selected ? colors.primary : colors.surface,
                          ...focusRing(focusedIdx === i, selected ? colors.onPrimary : colors.primary),
                        }}
                      >
                        <AppText numberOfLines={1} style={{ flex: 1, minWidth: 0, color: selected ? colors.onPrimary : colors.textPrimary, fontWeight: selected ? '700' : '500' }}>
                          {currencyLabel(c)}
                        </AppText>
                        {c.code === defaultCode && (
                          <AppText variant="small" style={{ color: selected ? colors.onPrimary : colors.primaryText, fontWeight: '700' }}>
                            Default
                          </AppText>
                        )}
                        {selected && <Icon name="check" color={colors.onPrimary} size={18} />}
                      </Pressable>
                    );
                  })}
                </View>
              </ScrollView>
              <Button testID={`${testID}-cancel`} label="Cancel" variant="secondary" onPress={close} />
            </View>
          </KeyboardAvoidingView>
        </SurfaceContext.Provider>
      </Modal>
    </View>
  );
}
