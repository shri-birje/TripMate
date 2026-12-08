import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { OWNER_ATTESTED_LABEL, effectiveStatusNote, isOwnerAttested, methodLabel, whenLabel, type Repayment, type RepaymentReversal, type TripDetails } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import { SurfaceContext } from '../../components/Surface';
import { formatMoney } from '../../lib/format';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import { PaymentDirection, RepaymentStatusChip, ReversalStatusChip, WRAPS, useNameOf } from './RepaymentParts';

/**
 * One repayment as a structured card. Top line: its status (a labelled chip) and the amount; the two can wrap onto separate lines on a
 * narrow screen, so neither is ever pushed outside the card. Below: who paid whom, how and when it was recorded, the optional note and,
 * where it applies, that a correction is open or was applied. Opens the repayment's own screen and remembers which filter it was opened
 * from, so coming back lands on the same list. Pending, rejected and cancelled payments never look like a confirmed one.
 *
 * `needsAction` marks a payment the signed-in person can answer; it is shown in words, never by colour alone.
 */
export function RepaymentCard({
  details,
  repayment: r,
  reversals,
  onRow = true,
  returnFilter,
  needsAction = false,
}: {
  details: TripDetails;
  repayment: Repayment;
  reversals: readonly RepaymentReversal[];
  onRow?: boolean;
  returnFilter?: string;
  needsAction?: boolean;
}) {
  const router = useRouter();
  const { colors } = useTheme();
  const name = useNameOf(details);
  const note = effectiveStatusNote(r, reversals);
  const mine = reversals.filter((v) => v.repaymentId === r.id).sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : -1));
  const latest = mine[0];
  const money = formatMoney(r.amountMinor, details.trip.currency);
  const proxy = r.createdBy !== r.fromMemberId;
  return (
    <SurfaceContext.Provider value="surface">
      <Pressable
        testID={`repayment-card-${r.id}`}
        onPress={() => router.push(`/trips/${details.trip.id}/repayments/${r.id}${returnFilter ? `?status=${returnFilter}` : ''}`)}
        role="link"
        aria-label={`${name(r.fromMemberId)} paid ${name(r.toMemberId)} ${money}, ${r.status}${needsAction ? ', needs your response' : ''}`}
        style={({ pressed }) => ({ alignSelf: 'stretch', maxWidth: '100%', gap: spacing.sm, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, minHeight: 44, opacity: pressed ? 0.85 : 1 })}
      >
        {/* status and amount: a wrapping row, so on a narrow screen or with large text the amount drops under the status instead of leaving the card */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.md, rowGap: spacing.xs }}>
          <RepaymentStatusChip status={r.status} onRow={onRow} testID={`repayment-status-${r.id}`} />
          <AppText variant="heading" style={[{ fontSize: 18, lineHeight: 24, fontVariant: ['tabular-nums'] }, WRAPS]} testID={`repayment-amount-${r.id}`}>
            {money}
          </AppText>
        </View>
        {r.status === 'confirmed' && mine.some((v) => v.status === 'applied') && (
          <AppText variant="small" tone="secondary" style={[{ fontWeight: '700' }, WRAPS]} testID={`repayment-reversed-${r.id}`}>
            Reversed: no longer counts in the balances
          </AppText>
        )}
        {isOwnerAttested(r) && (
          <AppText variant="small" tone="brand" style={[{ fontWeight: '700' }, WRAPS]} testID={`repayment-attested-${r.id}`}>
            {OWNER_ATTESTED_LABEL}
          </AppText>
        )}
        {needsAction && (
          <AppText variant="small" tone="brand" style={{ fontWeight: '700' }} testID={`repayment-needs-${r.id}`}>
            Needs your response
          </AppText>
        )}
        <PaymentDirection from={name(r.fromMemberId)} to={name(r.toMemberId)} testID={`repayment-direction-${r.id}`} />
        <AppText variant="small" tone="secondary" style={WRAPS} testID={`repayment-meta-${r.id}`}>
          {`${methodLabel(r.method)} · recorded ${whenLabel(r.createdAt)}`}
        </AppText>
        {proxy && (
          <AppText variant="small" tone="secondary" style={WRAPS} testID={`repayment-proxy-${r.id}`}>
            {`Recorded by ${name(r.createdBy)} for ${name(r.fromMemberId)}`}
          </AppText>
        )}
        {r.note && (
          <AppText variant="small" style={WRAPS} testID={`repayment-note-${r.id}`}>
            {`“${r.note}”`}
          </AppText>
        )}
        {r.status === 'confirmed' && latest && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
            <AppText variant="small" tone="secondary">
              Correction:
            </AppText>
            <ReversalStatusChip status={latest.status} onRow={onRow} testID={`repayment-reversal-${r.id}`} />
          </View>
        )}
        {note && (
          <AppText variant="small" tone="secondary" style={WRAPS} testID={`repayment-effect-${r.id}`}>
            {note}
          </AppText>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2 }}>
          <AppText variant="small" tone="brand" style={{ fontWeight: '600' }}>
            Details
          </AppText>
          <View style={{ transform: [{ rotate: '-90deg' }] }}>
            <Icon name="chevron" color={colors.primaryText} size={18} />
          </View>
        </View>
      </Pressable>
    </SurfaceContext.Provider>
  );
}
