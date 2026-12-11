import { Pressable, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { hapticSelect } from '../../lib/haptics';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import type { HomeChip, StatusFilter } from './homeFilters';

/** The four status filters under the open search. One is always selected (All by default); they wrap rather than scroll, so none is ever cut off. */
export function HomeChips({ chips, activeId, onChange }: { chips: HomeChip[]; activeId: StatusFilter; onChange: (id: StatusFilter) => void }) {
  const { colors } = useTheme();
  return (
    <View testID="home-chips" role="radiogroup" aria-label="Filter by trip status" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {chips.map((c) => {
        const on = c.id === activeId;
        return (
          <Pressable
            key={c.id}
            testID={`home-chip-${c.id}`}
            role="radio"
            aria-checked={on}
            aria-label={`${c.label}, ${c.count} ${c.count === 1 ? 'trip' : 'trips'}${on ? ', selected' : ''}`}
            onPress={() => {
              if (on) return;
              hapticSelect();
              onChange(c.id);
            }}
            style={({ pressed }) => ({
              minHeight: 40,
              paddingHorizontal: 14,
              borderRadius: 20,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              backgroundColor: on ? colors.primary : colors.surface,
              borderWidth: 1,
              borderColor: on ? colors.primary : colors.border,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <AppText variant="small" style={{ fontWeight: '600', color: on ? colors.onPrimary : colors.textPrimary }}>
              {c.label}
            </AppText>
            <AppText variant="small" style={{ color: on ? colors.onPrimary : colors.textSecondaryOnSurface, opacity: on ? 0.85 : 1 }}>
              {c.count}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
