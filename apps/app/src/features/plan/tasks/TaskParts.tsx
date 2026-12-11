import { View } from 'react-native';
import { AppText } from '../../../components/AppText';
import { radius, spacing } from '../../../theme/tokens';
import { useTheme } from '../../../theme/ThemeProvider';

/** A small, calm "Overdue" mark in the warm accent (text plus a soft tint, never colour alone). */
export function OverdueTag({ testID }: { testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={{ paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.md, backgroundColor: colors.surface2 }}>
      <AppText variant="small" style={{ fontWeight: '600', color: colors.statusWarnOnSurface }}>
        Overdue
      </AppText>
    </View>
  );
}

/** The device's own calendar day, YYYY-MM-DD. */
export function localTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** "12 Dec 2026" from "2026-12-12". */
export function dueLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** "5 Dec 2026" from an ISO timestamp, in the viewer's time zone. */
export function stampLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
