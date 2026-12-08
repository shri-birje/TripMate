import { useState } from 'react';
import { Image, Pressable, ScrollView, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import type { SceneKind } from '../../components/TripScene';
import { COVER_CATEGORIES, PHOTOS, isCoverKey, photoFor } from '../../lib/photoCatalog';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

interface Props {
  /** The chosen photograph's key, or null for "Automatic" (a photo picked from the trip's place). */
  value: string | null;
  onChange: (value: string | null) => void;
  /** The trip id (or any stable text) that drives the automatic choice. */
  seed: string;
  scene: SceneKind;
}

/** Choose a trip's cover: an "Automatic" option, category chips, a thumbnail grid and a live preview. Selected states use a check mark and a heavier outline, not colour alone. */
export function CoverPicker({ value, onChange, seed, scene }: Props) {
  const { colors } = useTheme();
  const [cat, setCat] = useState(COVER_CATEGORIES[0]!.key);
  const category = COVER_CATEGORIES.find((c) => c.key === cat) ?? COVER_CATEGORIES[0]!;
  const preview = photoFor(scene, seed, value);

  return (
    <View testID="cover-picker" style={{ gap: spacing.sm }}>
      <AppText variant="subheading">Cover photo</AppText>
      <View style={{ height: 140, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface2 }}>
        {preview && <Image source={preview.source} accessibilityIgnoresInvertColors aria-hidden resizeMode="cover" style={{ width: '100%', height: '100%' }} />}
      </View>
      <AppText variant="small" tone="secondary" testID="cover-preview-label">
        {isCoverKey(value) ? `Selected: ${PHOTOS[value].alt}` : 'Automatic: chosen from your destination.'}
      </AppText>

      <Pressable
        testID="cover-auto"
        role="radio"
        aria-checked={value === null}
        aria-label="Automatic cover"
        onPress={() => onChange(null)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.md - 2, borderRadius: radius.md, borderWidth: value === null ? 2 : 1, borderColor: value === null ? colors.primaryText : colors.border, backgroundColor: colors.surface }}
      >
        {value === null && <Icon name="check" color={colors.primaryText} size={18} />}
        <AppText style={{ fontWeight: '600' }}>Automatic</AppText>
      </Pressable>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} role="tablist" contentContainerStyle={{ gap: spacing.sm, paddingVertical: 2 }}>
        {COVER_CATEGORIES.map((c) => {
          const on = c.key === cat;
          return (
            <Pressable
              key={c.key}
              testID={`cover-cat-${c.key}`}
              role="tab"
              aria-selected={on}
              onPress={() => setCat(c.key)}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: 999, backgroundColor: on ? colors.primary : colors.surface, borderWidth: 1, borderColor: on ? colors.primary : colors.border }}
            >
              <AppText variant="small" style={{ fontWeight: '700', color: on ? colors.onPrimary : colors.textPrimary }}>
                {c.label}
              </AppText>
            </Pressable>
          );
        })}
      </ScrollView>

      <View role="radiogroup" aria-label={`${category.label} photos`} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {category.slugs.map((slug) => {
          const on = value === slug;
          return (
            <Pressable
              key={slug}
              testID={`cover-${slug}`}
              role="radio"
              aria-checked={on}
              aria-label={PHOTOS[slug].alt}
              onPress={() => onChange(slug)}
              style={{ width: 104, height: 78, borderRadius: radius.md, overflow: 'hidden', borderWidth: on ? 3 : 1, borderColor: on ? colors.primaryText : colors.border }}
            >
              <Image source={PHOTOS[slug].thumb} accessibilityIgnoresInvertColors aria-hidden resizeMode="cover" style={{ width: '100%', height: '100%' }} />
              {on && (
                <View style={{ position: 'absolute', right: 4, top: 4, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="check" color={colors.onPrimary} size={14} />
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
