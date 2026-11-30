import { useMemo } from 'react';
import { View, type TextStyle } from 'react-native';
import { personLabels, personName, repaymentStateLabel, reversalStateLabel, type RepaymentState, type ReversalState, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Icon, type IconName } from '../../components/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';

/** A member id as a name ("Gita", or "Gita (left)" for someone who left). Names come from the trip's members; rows only hold ids. */
export function useNameOf(details: TripDetails): (memberId: string) => string {
  return useMemo(() => {
    const labels = personLabels(details);
    return (id: string) => personName(labels, id);
  }, [details]);
}

type Tone = 'warn' | 'ok' | 'error' | 'neutral';

/**
 * A compact status label. The status is never carried by colour alone: every chip has its word and a small drawn symbol.
 * Pending = muted amber with a clock, Confirmed = green with a tick, Rejected = red with a cross, Cancelled = grey with a dash.
 * `onRow` picks the lighter fill when the chip sits on a tonal row instead of a card.
 */
export function StatusChip({ label, tone, icon, onRow = false, testID }: { label: string; tone: Tone; icon: IconName | 'dash'; onRow?: boolean; testID?: string }) {
  const { colors } = useTheme();
  const color = tone === 'warn' ? colors.statusWarnOnSurface : tone === 'ok' ? colors.statusOkOnSurface : tone === 'error' ? colors.statusErrorOnSurface : colors.textSecondaryOnSurface;
  return (
    <View
      testID={testID}
      aria-label={`Status: ${label}`}
      style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', gap: 4, paddingHorizontal: spacing.sm + 2, paddingVertical: 3, borderRadius: 999, backgroundColor: onRow ? colors.surface : colors.surface2 }}
    >
      {icon === 'dash' ? <View aria-hidden style={{ width: 12, height: 2, borderRadius: 1, backgroundColor: color }} /> : <Icon name={icon} color={color} size={14} />}
      <AppText variant="small" style={{ color, fontWeight: '700', fontSize: 12, lineHeight: 16 }}>
        {label}
      </AppText>
    </View>
  );
}

const REPAYMENT_TONE: Record<RepaymentState, { tone: Tone; icon: IconName | 'dash' }> = {
  pending: { tone: 'warn', icon: 'clock' },
  confirmed: { tone: 'ok', icon: 'check' },
  rejected: { tone: 'error', icon: 'close' },
  cancelled: { tone: 'neutral', icon: 'dash' },
};

export function RepaymentStatusChip({ status, onRow, testID }: { status: RepaymentState; onRow?: boolean; testID?: string }) {
  const s = REPAYMENT_TONE[status];
  return <StatusChip label={repaymentStateLabel(status)} tone={s.tone} icon={s.icon} {...(onRow !== undefined ? { onRow } : {})} {...(testID ? { testID } : {})} />;
}

const REVERSAL_TONE: Record<ReversalState, { tone: Tone; icon: IconName | 'dash' }> = {
  requested: { tone: 'warn', icon: 'clock' },
  override_proposed: { tone: 'warn', icon: 'clock' },
  applied: { tone: 'neutral', icon: 'check' },
  declined: { tone: 'neutral', icon: 'close' },
  withdrawn: { tone: 'neutral', icon: 'dash' },
  override_refused: { tone: 'neutral', icon: 'close' },
};

export function ReversalStatusChip({ status, onRow, testID }: { status: ReversalState; onRow?: boolean; testID?: string }) {
  const s = REVERSAL_TONE[status];
  return <StatusChip label={reversalStateLabel(status)} tone={s.tone} icon={s.icon} {...(onRow !== undefined ? { onRow } : {})} {...(testID ? { testID } : {})} />;
}

/** Text style that lets long words and names break onto the next line instead of pushing the card wider (web needs overflowWrap). */
export const WRAPS = { flexShrink: 1, minWidth: 0, overflowWrap: 'anywhere' } as unknown as TextStyle;

/** "Ravi → Priya": two names with a drawn arrow between them, in a row that wraps on narrow screens. Long names wrap inside the card. */
export function PaymentDirection({ from, to, testID }: { from: string; to: string; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} aria-label={`${from} paid ${to}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.xs, maxWidth: '100%' }}>
      <AppText style={[{ fontWeight: '700' }, WRAPS]} testID={testID ? `${testID}-from` : undefined}>
        {from}
      </AppText>
      <Icon name="arrowRight" color={colors.textSecondaryOnSurface} size={20} />
      <AppText style={[{ fontWeight: '700' }, WRAPS]} testID={testID ? `${testID}-to` : undefined}>
        {to}
      </AppText>
    </View>
  );
}

/**
 * A label and its value. Side by side while there is room; when there is not (a narrow phone, large text, a long date or a long reason)
 * the value drops under its label instead of being squeezed or pushed outside the card.
 */
export function KeyValue({ label, value, testID, labelBasis = 88 }: { label: string; value: string; testID?: string; labelBasis?: number }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm, maxWidth: '100%' }}>
      <AppText variant="small" tone="secondary" style={{ flexBasis: labelBasis, flexShrink: 0, flexGrow: 0 }}>
        {label}
      </AppText>
      <AppText variant="small" style={[{ flexGrow: 1, flexBasis: 150 }, WRAPS]} testID={testID}>
        {value}
      </AppText>
    </View>
  );
}
