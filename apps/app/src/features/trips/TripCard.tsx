import { useState } from 'react';
import { Image, View } from 'react-native';
import { formatDateRange, tripPhase, type Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { PressableScale } from '../../components/PressableScale';
import { SurfaceContext } from '../../components/Surface';
import { sceneFor } from '../../components/TripScene';
import { formatMoney, peopleLabel } from '../../lib/format';
import { photoFor } from '../../lib/photoCatalog';
import { todayIso } from '../../lib/today';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useTripCoverUrl } from './coverPhotoApi';
import { StatusChip } from './PhaseBadge';

const THUMB = 92;

/** Phone only: a long-press opens the trip's quick menu; `actions` lets a screen reader reach the same actions without a long-press. */
export interface TripCardLongPress {
  onLongPress: () => void;
  actions: { name: string; label: string }[];
  onAction: (name: string) => void;
}

/**
 * One trip as a compact horizontal card: a photo thumbnail, then name, place, dates, status and (only if the app has them) people and budget.
 * When `onPress` is given the whole card is a button that opens the trip.
 */
export function TripCard({ trip, onPress, longPress }: { trip: Trip; onPress?: () => void; longPress?: TripCardLongPress }) {
  const { colors } = useTheme();
  const archived = trip.status === 'archived';
  const phase = tripPhase(trip.startDate, trip.endDate, todayIso());
  const dates = formatDateRange(trip.startDate, trip.endDate);
  const photo = photoFor(sceneFor(trip.id, `${trip.destination} ${trip.name}`), trip.id, trip.coverKey);
  const coverUrl = useTripCoverUrl(trip.coverImagePath).data ?? null;
  const [customFailed, setCustomFailed] = useState(false);
  const custom = coverUrl && !customFailed ? coverUrl : null;
  const facts = [trip.memberCount !== null ? peopleLabel(trip.memberCount) : null, trip.budgetMinor !== null ? `Budget ${formatMoney(trip.budgetMinor, trip.currency)}` : null].filter(Boolean).join(' · ');

  const card = (
    <SurfaceContext.Provider value="surface">
      <View style={{ flexDirection: 'row', alignItems: 'stretch', gap: spacing.md - 2, padding: spacing.sm + 2, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border }}>
        <View style={{ width: THUMB, minHeight: THUMB, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.surface2 }}>
          {photo && <Image source={custom ? { uri: custom } : photo.thumb} accessibilityIgnoresInvertColors aria-hidden resizeMode="cover" onError={() => setCustomFailed(true)} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }} />}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2, justifyContent: 'center' }}>
          <View style={{ flexDirection: 'row', marginBottom: 2 }}>
            {archived ? <StatusChip kind="archived" testID={`archived-tag-${trip.id}`} /> : <StatusChip kind={phase} />}
          </View>
          <AppText variant="subheading" numberOfLines={2}>
            {trip.name}
          </AppText>
          <AppText variant="small" tone="secondary" numberOfLines={1}>
            {trip.destination}
          </AppText>
          <AppText variant="small" tone="secondary" numberOfLines={1} style={{ fontWeight: '600' }}>
            {dates}
          </AppText>
          {facts !== '' && (
            <AppText variant="small" tone="secondary" numberOfLines={1}>
              {facts}
            </AppText>
          )}
        </View>
      </View>
    </SurfaceContext.Provider>
  );

  if (!onPress) return <View testID={`trip-card-${trip.id}`}>{card}</View>;
  return (
    <PressableScale
      testID={`trip-card-${trip.id}`}
      onPress={onPress}
      {...(longPress
        ? {
            onLongPress: longPress.onLongPress,
            delayLongPress: 400,
            accessibilityActions: longPress.actions,
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => longPress.onAction(e.nativeEvent.actionName),
          }
        : {})}
      role="button"
      aria-label={`Open ${archived ? 'archived ' : ''}trip ${trip.name}, ${trip.destination}, ${dates}`}
    >
      {card}
    </PressableScale>
  );
}
