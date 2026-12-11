import { Pressable, ScrollView } from 'react-native';
import { AppText } from '../../components/AppText';
import { StaggerIn } from '../../components/StaggerIn';
import { hapticSelect } from '../../lib/haptics';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import type { HomeChip } from './homeFilters';

/** The quick filters under the open search: statuses and places taken from the person's real trips. One at a time; tap again to clear. */
export function HomeChips({ chips, activeId, onChange }: { chips: HomeChip[]; activeId: string | null; onChange: (id: string | null) => void }) {
  const { colors } = useTheme();
  if (chips.length === 0) return null;
  return (
    <ScrollView testID="home-chips" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing.sm, paddingVertical: 2, paddingRight: spacing.md }} accessibilityLabel="Quick filters">
      {chips.map((c, i) => {
        const on = c.id === activeId;
        return (
          <StaggerIn key={c.id} index={i}>
            <Pressable
              testID={`home-chip-${c.id}`}
              role="button"
              aria-pressed={on}
              aria-label={`${c.label}, ${c.count} ${c.count === 1 ? 'trip' : 'trips'}${on ? ', selected' : ''}`}
              onPress={() => {
                hapticSelect();
                onChange(on ? null : c.id);
              }}
              style={({ pressed }) => ({
                minHeight: 36,
                paddingHorizontal: 14,
                borderRadius: 18,
                justifyContent: 'center',
                backgroundColor: on ? colors.primary : colors.surface,
                borderWidth: 1,
                borderColor: on ? colors.primary : colors.border,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <AppText variant="small" style={{ fontWeight: '600', color: on ? colors.onPrimary : colors.textPrimary }}>
                {c.label}
              </AppText>
            </Pressable>
          </StaggerIn>
        );
      })}
    </ScrollView>
  );
}
