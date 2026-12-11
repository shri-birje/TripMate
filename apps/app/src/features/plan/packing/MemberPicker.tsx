import { Pressable, View } from 'react-native';
import type { FormerMember, TripMember } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { radius, spacing } from '../../../theme/tokens';
import { useTheme } from '../../../theme/ThemeProvider';

/** A small selectable pill (single choice). */
export function Chip({ label, selected, onPress, testID, disabled = false }: { label: string; selected: boolean; onPress: () => void; testID?: string; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={disabled ? undefined : onPress}
      role="radio"
      aria-label={label}
      aria-checked={selected}
      aria-disabled={disabled}
      style={({ pressed }) => ({
        minHeight: 40,
        justifyContent: 'center',
        paddingHorizontal: spacing.md,
        borderRadius: radius.xl,
        backgroundColor: selected ? colors.primary : colors.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      <AppText variant="small" style={{ fontWeight: '600', color: selected ? colors.onPrimary : colors.textPrimary }}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** Pick who is responsible: nobody, or one ACTIVE member (guests included). `current` may be a former member, shown as kept until changed. */
export function MemberPicker({ label, members, value, onChange, testIDPrefix, formerSelected = false }: { label: string; members: readonly TripMember[]; value: string; onChange: (id: string) => void; testIDPrefix: string; formerSelected?: boolean }) {
  return (
    <View style={{ gap: spacing.xs }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <View role="radiogroup" aria-label={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Chip testID={`${testIDPrefix}-none`} label="Unassigned" selected={value === ''} onPress={() => onChange('')} />
        {formerSelected && <Chip testID={`${testIDPrefix}-former`} label="Former member" selected onPress={() => undefined} />}
        {members.map((m) => (
          <Chip key={m.id} testID={`${testIDPrefix}-${m.id}`} label={m.displayName + (m.isGuest ? ' (guest)' : '')} selected={value === m.id} onPress={() => onChange(m.id)} />
        ))}
      </View>
    </View>
  );
}

/** id -> who they are now, for people who may since have left (their names stay, but only as "Former member" where assigned). */
export function memberDirectory(members: readonly TripMember[], former: readonly FormerMember[]): Map<string, { display_name: string; status: string }> {
  const map = new Map<string, { display_name: string; status: string }>();
  for (const m of members) map.set(m.id, { display_name: m.displayName, status: 'active' });
  for (const f of former) map.set(f.id, { display_name: f.displayName, status: f.status });
  return map;
}

/** "Name" for a person who made a change, or "Former member". */
export function personName(dir: Map<string, { display_name: string; status: string }>, memberId: string | null | undefined): string {
  const m = memberId ? dir.get(memberId) : undefined;
  return m && m.status === 'active' ? m.display_name : 'Former member';
}
