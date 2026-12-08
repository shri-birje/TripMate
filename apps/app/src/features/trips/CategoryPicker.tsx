import { useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { SurfaceContext } from '../../components/Surface';
import { focusRing } from '../../components/focusRing';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { categoryIconName } from './chartColors';
import { NONE_VALUE, buildPickerItems, gridColumns, initialIndex, nextIndex, usesBottomSheet, valueForSelection, type PickerCategory, type PickerItem } from './categoryGrid';

interface Props {
  /** The visible field label, e.g. "Category". */
  label: string;
  categories: readonly PickerCategory[];
  /** The chosen category key, or null for none. */
  value: string | null;
  onChange: (key: string | null) => void;
  /** Offer a "None" option (an expense may have no category; a category budget must have one). */
  allowNone?: boolean;
  placeholder?: string;
  /** Field testID; options are `${testID}-${key}`, plus `-sheet`, `-cancel`, `-backdrop`. */
  testID: string;
}

type WebKeyEvent = { key: string; preventDefault: () => void };
type Focusable = { focus?: () => void };

/**
 * A category field that opens a picker: a bottom sheet on a phone, a centred panel on a wide screen. Every category is a tile in an
 * icon grid (no sideways scrolling). Choosing one closes it; Cancel, Escape or the backdrop closes it and keeps the current choice.
 * The modal traps focus; focus starts on the chosen tile and returns to the field afterwards. Arrow keys move, Enter/Space choose.
 */
export function CategoryPicker({ label, categories, value, onChange, allowNone = false, placeholder = 'Choose a category', testID }: Props) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const trigger = useRef<Focusable | null>(null);
  const tiles = useRef<(Focusable | null)[]>([]);
  const [active, setActive] = useState(0);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);

  const items: PickerItem[] = buildPickerItems(categories, { includeNone: allowNone });
  const current = value ?? (allowNone ? NONE_VALUE : '');
  const chosen = items.find((i) => i.value === current) ?? null;
  const sheet = usesBottomSheet(width);
  const panelWidth = sheet ? width : Math.min(440, width);
  const cols = gridColumns(panelWidth - spacing.md * 2);

  const show = () => {
    setActive(initialIndex(items, current));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setTimeout(() => trigger.current?.focus?.(), 0); // the field gets focus back
  };
  const choose = (v: string) => {
    onChange(valueForSelection(v));
    close();
  };

  // focus moves into the picker, onto the chosen tile
  useEffect(() => {
    if (!open) return;
    if (Platform.OS !== 'web') return;
    const t = setTimeout(() => tiles.current[active]?.focus?.(), 60);
    return () => clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: WebKeyEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (typeof document === 'undefined') return; // keyboard navigation is web-only
    if (document.activeElement && !tiles.current.includes(document.activeElement as Focusable)) return; // arrows only move while a tile has focus
    const to = nextIndex(active, e.key, items.length, cols);
    if (to === null) return;
    e.preventDefault();
    setActive(to);
    tiles.current[to]?.focus?.();
  };

  const shownLabel = chosen ? chosen.label : placeholder;
  const tileGap = spacing.sm;
  // usable width inside the sheet: window (less the centred panel's outer padding) minus sheet padding and border
  const innerWidth = (sheet ? width : Math.min(440, width - spacing.lg * 2)) - spacing.md * 2 - 2;
  const nativeTileWidth = Math.floor((innerWidth - tileGap * (cols - 1)) / cols);

  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <Pressable
        ref={trigger as never}
        testID={testID}
        role="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${shownLabel}. Change`}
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
          backgroundColor: pressed ? colors.surface2 : colors.surface,
          ...focusRing(focused, colors.primary),
        })}
      >
        <Icon name={chosen ? (chosen.value === NONE_VALUE ? 'dots' : categoryIconName(chosen.icon)) : 'tag'} color={colors.textSecondary} size={20} />
        <AppText testID={`${testID}-value`} style={{ flex: 1, minWidth: 0, fontWeight: chosen ? '600' : '400' }} tone={chosen ? 'primary' : 'secondary'} numberOfLines={1}>
          {shownLabel}
        </AppText>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
          <Icon name="chevron" color={colors.textSecondary} size={18} />
        </View>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <SurfaceContext.Provider value="surface">
          {/* The dimmed backdrop is the one colour that is not a theme token: it must darken whatever is behind it in both themes. */}
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: sheet ? 'flex-end' : 'center', alignItems: 'center', padding: sheet ? 0 : spacing.lg }}>
            <Pressable testID={`${testID}-backdrop`} aria-hidden tabIndex={-1} onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
            <View
              testID={`${testID}-sheet`}
              role="dialog"
              aria-modal
              aria-label={`Choose ${label.toLowerCase()}`}
              {...({ onKeyDown } as object)}
              style={{
                width: '100%',
                maxWidth: sheet ? undefined : 440,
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
              <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
                <View
                  testID={`${testID}-options`}
                  role="radiogroup"
                  aria-label={label}
                  style={{ flexDirection: 'row', flexWrap: 'wrap', gap: tileGap }}
                >
                  {items.map((it, i) => {
                    const selected = it.value === current;
                    const fg = selected ? colors.onPrimary : colors.textPrimary;
                    return (
                      <Pressable
                        key={it.value}
                        ref={((el: Focusable | null) => {
                          tiles.current[i] = el;
                        }) as never}
                        testID={`${testID}-${it.value === NONE_VALUE ? 'none' : it.value}`}
                        role="radio"
                        aria-label={it.label}
                        aria-checked={selected}
                        tabIndex={i === active ? 0 : -1}
                        onPress={() => choose(it.value)}
                        onFocus={() => {
                          setActive(i);
                          setFocusedIdx(i);
                        }}
                        onBlur={() => setFocusedIdx((f) => (f === i ? null : f))}
                        style={{
                          flexGrow: 0,
                          ...(Platform.OS === 'web'
                            ? {
                                width: `${(100 / cols).toFixed(4)}%` as `${number}%`,
                                // each tile is one column wide less its share of the gaps, so the row never overflows
                                maxWidth: `calc(${(100 / cols).toFixed(4)}% - ${(tileGap * (cols - 1)) / cols}px)` as never,
                              }
                            : { width: nativeTileWidth }), // calc() is web-only: native needs a plain number
                          minHeight: 76,
                          paddingVertical: spacing.sm,
                          paddingHorizontal: spacing.xs,
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: spacing.xs,
                          borderRadius: radius.md,
                          borderWidth: 1,
                          borderColor: selected ? colors.primary : colors.border,
                          backgroundColor: selected ? colors.primary : colors.surface,
                          ...focusRing(focusedIdx === i, selected ? colors.onPrimary : colors.primary),
                        }}
                      >
                        <Icon name={it.value === NONE_VALUE ? 'dots' : categoryIconName(it.icon)} color={selected ? colors.onPrimary : colors.textSecondary} size={22} />
                        <AppText numberOfLines={2} style={{ color: fg, fontSize: 13, lineHeight: 16, textAlign: 'center', fontWeight: selected ? '700' : '500' }}>
                          {it.label}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </ScrollView>
              <Button testID={`${testID}-cancel`} label="Cancel" variant="secondary" onPress={close} />
            </View>
          </View>
        </SurfaceContext.Provider>
      </Modal>
    </View>
  );
}
