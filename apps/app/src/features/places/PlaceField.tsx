import type { DestinationPlace } from '@tripmate/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { TextField } from '../../components/TextField';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { canSearch, nextActiveIndex, sharedPlaceSearcher, type PlaceSearcher, type PlaceSuggestion } from './placesApi';

export const PLACES_ERROR_MESSAGE = 'Suggestions are unavailable right now. You can still type the place.';
export const PLACES_EMPTY_MESSAGE = 'No matching places. You can keep what you typed.';

type Status = 'idle' | 'loading' | 'ready' | 'error';

export const PLACES_ATTRIBUTION = 'Place data: GeoNames (CC BY 4.0). Live search: Open-Meteo.com';

interface Props {
  /** Test id of the text input itself. */
  testID?: string;
  /** Prefix for the parts of the list: PREFIX-suggestions, PREFIX-option-N, PREFIX-loading, PREFIX-error, PREFIX-empty, PREFIX-attribution. Default 'place'. Give each field on one screen its own. */
  testIDPrefix?: string;
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  /** The chosen place data, or null when the text is free-typed. Editing the text clears it. */
  place: DestinationPlace | null;
  onPlaceChange: (place: DestinationPlace | null) => void;
  error?: string | undefined;
  placeholder?: string | undefined;
  maxLength?: number | undefined;
  disabled?: boolean | undefined;
  /** Injectable for tests; defaults to the session-wide geocoder searcher. */
  searcher?: PlaceSearcher;
}

/**
 * PlaceField: a text field with optional place suggestions (cities, landmarks, addresses). Reusable (trip destination now, itinerary activities later).
 * It is ALWAYS a working plain text field: if the service is down or nothing is chosen, the typed text is simply the value.
 *
 * Props:
 *   label, value, onChangeText   the visible text (controlled by the parent)
 *   place, onPlaceChange         the chosen place metadata { address, lat, lng } or null; the field clears it (calls onPlaceChange(null)) as soon as the
 *                                text no longer equals the text of the selected place, so stale coordinates are never kept
 *   testID                       test id of the input; testIDPrefix (default 'place') prefixes the list parts, so two fields on one screen can differ
 *   placeholder, maxLength, error, disabled   as on TextField
 *   searcher                     injectable for tests (default: the session-wide geocoder searcher; in-memory cache only, nothing is stored or logged)
 * Suggestions come from Open-Meteo's geocoding API (GeoNames data); the list shows the attribution line.
 */
export function PlaceField({ testID = 'place-field', testIDPrefix = 'place', label, value, onChangeText, place, onPlaceChange, error, placeholder, maxLength, disabled, searcher }: Props) {
  const { colors } = useTheme();
  const [status, setStatus] = useState<Status>('idle');
  const [items, setItems] = useState<PlaceSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const engine = useRef<PlaceSearcher>(searcher ?? sharedPlaceSearcher());
  // Only typing by the person triggers a search (not a value set by choosing a suggestion or by loading the trip).
  const typed = useRef(false);
  // The text the current place belongs to: the chosen suggestion's name, or (for a place loaded with the form) the text it was loaded with.
  const placeText = useRef<string | null>(place ? value : null);
  const placeRef = useRef<DestinationPlace | null>(place);
  if (place !== placeRef.current) {
    if (place && placeText.current === null) placeText.current = value;
    placeRef.current = place;
  }
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!typed.current) return;
    if (!canSearch(value)) {
      engine.current.cancel();
      setStatus('idle');
      setItems([]);
      return;
    }
    let live = true;
    setStatus('loading');
    setActive(-1);
    engine.current.search(value).then(
      (result) => {
        if (!live || result === null) return;
        setItems(result);
        setStatus('ready');
      },
      () => {
        if (!live) return;
        setItems([]);
        setStatus('error');
      },
    );
    return () => {
      live = false;
    };
  }, [value]);

  useEffect(() => {
    const searcherInUse = engine.current;
    return () => {
      searcherInUse.cancel();
      if (blurTimer.current) clearTimeout(blurTimer.current);
    };
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);

  function onType(text: string) {
    typed.current = true;
    if (blurTimer.current) clearTimeout(blurTimer.current);
    if (place && text.trim() !== (placeText.current ?? '').trim()) onPlaceChange(null); // edited away from the chosen place: its address and coordinates are stale
    setOpen(true);
    onChangeText(text);
  }

  function choose(s: PlaceSuggestion) {
    typed.current = false;
    engine.current.cancel();
    const chosen: DestinationPlace = { address: s.address, lat: s.lat, lng: s.lng };
    placeText.current = s.name;
    placeRef.current = chosen;
    onChangeText(s.name);
    onPlaceChange(chosen);
    setStatus('idle');
    setItems([]);
    close();
  }

  const visible = open && status !== 'idle';

  return (
    <View style={{ gap: spacing.xs }}>
      <TextField
        testID={testID}
        label={label}
        value={value}
        onChangeText={onType}
        error={error}
        helper={place?.address ?? undefined}
        placeholder={placeholder}
        autoCapitalize="words"
        returnKeyType="next"
        maxLength={maxLength}
        editable={!disabled}
        onBlurField={() => {
          blurTimer.current = setTimeout(close, 180);
        }}
        onKeyPress={(e) => {
          const key = e.nativeEvent.key;
          if (key === 'Escape') {
            if (visible) {
              close();
              (e as unknown as { preventDefault?: () => void }).preventDefault?.();
            }
            return;
          }
          if (!visible || status !== 'ready') return;
          if (key === 'Enter' && active >= 0 && items[active]) {
            (e as unknown as { preventDefault?: () => void }).preventDefault?.();
            choose(items[active]!);
            return;
          }
          const next = nextActiveIndex(key, active, items.length);
          if (next !== null) {
            (e as unknown as { preventDefault?: () => void }).preventDefault?.();
            setActive(next);
          }
        }}
      />
      {visible && (
        <View
          testID={testIDPrefix + '-suggestions'}
          {...({ role: 'listbox' } as object)}
          aria-label="Place suggestions"
          style={{ borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}
        >
          {status === 'loading' && (
            <View testID={testIDPrefix + '-loading'} role="status" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md }}>
              <ActivityIndicator size="small" color={colors.primaryText} />
              <AppText variant="small" tone="secondary">Looking for places…</AppText>
            </View>
          )}
          {status === 'error' && (
            <View testID={testIDPrefix + '-error'} role="alert" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
              <AppText variant="small" tone="secondary">{PLACES_ERROR_MESSAGE}</AppText>
            </View>
          )}
          {status === 'ready' && items.length === 0 && (
            <View testID={testIDPrefix + '-empty'} role="status" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
              <AppText variant="small" tone="secondary">{PLACES_EMPTY_MESSAGE}</AppText>
            </View>
          )}
          {status === 'ready' &&
            items.map((s, i) => (
              <Pressable
                key={s.id}
                testID={testIDPrefix + '-option-' + i}
                role="option"
                aria-selected={i === active}
                accessibilityLabel={s.secondary ? `${s.name}, ${s.secondary}` : s.name}
                onPress={() => choose(s)}
                style={{
                  minHeight: 44,
                  justifyContent: 'center',
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  backgroundColor: i === active ? colors.surface2 : 'transparent',
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: colors.border,
                }}
              >
                <AppText style={{ fontWeight: '600' }} numberOfLines={1}>{s.name}</AppText>
                {s.secondary ? <AppText variant="small" tone="secondary" numberOfLines={1}>{s.secondary}</AppText> : null}
              </Pressable>
            ))}
          <View testID={testIDPrefix + '-attribution'} style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderTopWidth: 1, borderTopColor: colors.border }}>
            <AppText variant="small" tone="secondary">{PLACES_ATTRIBUTION}</AppText>
          </View>
        </View>
      )}
    </View>
  );
}
