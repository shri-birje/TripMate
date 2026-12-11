import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { daysLabel, formatDateRange, isTripAdmin, tripPhase, type TripDetails } from '@tripmate/core';
import { AppText } from '../../../../components/AppText';
import { Banner } from '../../../../components/Banner';
import { Button } from '../../../../components/Button';
import { Card } from '../../../../components/Card';
import { ConfirmDialog } from '../../../../components/ConfirmDialog';
import { ImageViewer } from '../../../../components/ImageViewer';
import { Screen } from '../../../../components/Screen';
import { sceneFor } from '../../../../components/TripScene';
import { TripPhoto } from '../../../../components/TripPhoto';
import { useUserId } from '../../../../features/auth/AuthProvider';
import { PlanHub } from '../../../../features/plan/hub/PlanHub';
import { CoverPhotoControls } from '../../../../features/trips/CoverPhotoControls';
import { LeaveTripSection } from '../../../../features/trips/LeaveTripSection';
import { useTripCoverUrl } from '../../../../features/trips/coverPhotoApi';
import { UnderlineTabs } from '../../../../components/UnderlineTabs';
import { ExpensesCard } from '../../../../features/trips/ExpensesCard';
import { PeopleCard } from '../../../../features/trips/PeopleCard';
import { PhaseBadge } from '../../../../features/trips/PhaseBadge';
import { useTripDetails } from '../../../../features/trips/tripDetailsApi';
import { useSetTripArchived } from '../../../../features/trips/tripEditApi';
import { DeleteTripSection } from '../../../../features/trips/DeleteTripSection';
import { TripEditError } from '../../../../features/trips/tripEditService';
import { isCoverKey, photoFor } from '../../../../lib/photoCatalog';
import { TAB_OPTIONS, parseTab, type TripTab } from '../../../../lib/tripTabs';
import { formatMoney } from '../../../../lib/format';
import { todayIso } from '../../../../lib/today';
import { useLayoutMode } from '../../../../lib/useLayoutMode';
import { useTheme } from '../../../../theme/ThemeProvider';
import { radius, spacing } from '../../../../theme/tokens';
import { TripHeaderSkeleton } from '../../../../components/skeletons';

/**
 * Trip Details: what you know about a trip you are on.
 *
 * Who may open a trip is decided by the database. If the trip is unknown, not yours, or you
 * were removed from it or left it, the database returns nothing and this screen shows ONE
 * combined "not available" message, so it never reveals whether a trip exists. Only genuine
 * connection problems get a different message (with Try again).
 *
 * Administrators also see Edit / Archive / Restore here. Hiding these from other people is a
 * convenience only: the database refuses the actions unless the caller is an active administrator.
 */
export default function TripDetailsScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  const router = useRouter();
  const { data, error, isPending, refetch, isFetching } = useTripDetails(tripId);

  return (
    <Screen>
      <View style={{ marginTop: spacing.md }}>
        <Link href="/" accessibilityRole="link" testID="trip-back-home">
          <AppText tone="brand" style={{ fontWeight: '600' }}>
            ← Home
          </AppText>
        </Link>
      </View>

      {isPending && (
        <TripHeaderSkeleton testID="trip-loading" />
      )}

      {error && !data && error.kind === 'unavailable' && (
        <Card>
          <AppText variant="heading" testID="trip-unavailable-title">
            Trip not available
          </AppText>
          <AppText testID="trip-unavailable">{error.message}</AppText>
          <Button testID="trip-unavailable-home" label="Back to Home" onPress={() => router.replace('/')} />
        </Card>
      )}

      {error && !data && error.kind !== 'unavailable' && (
        <Card>
          <Banner kind="error" testID="trip-error">
            {error.message}
          </Banner>
          <Button testID="trip-retry" label="Try again" variant="secondary" onPress={() => void refetch()} loading={isFetching} />
        </Card>
      )}

      {data && <Details details={data} reload={() => void refetch()} />}
    </Screen>
  );
}

type Pending = 'archive' | 'restore' | null;

function Details({ details, reload }: { details: TripDetails; reload: () => void }) {
  const { trip, lengthDays } = details;
  const router = useRouter();
  const { colors } = useTheme();
  const mode = useLayoutMode();
  const userId = useUserId();
  // "Today" and the trip's dates are both plain calendar days, so this comparison has no time-zone surprises.
  const phase = tripPhase(trip.startDate, trip.endDate, todayIso());
  const isAdmin = isTripAdmin(details, userId);
  const archived = trip.status === 'archived';

  const setArchived = useSetTripArchived(trip.id);
  // Guards against two taps landing before `setArchived.isPending` has re-rendered the button
  // disabled: a ref updates immediately, a render does not.
  const submitting = useRef(false);
  const [pending, setPending] = useState<Pending>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [coverOpen, setCoverOpen] = useState(false);
  const [actionError, setActionError] = useState<TripEditError | null>(null);

  function openDialog(which: Exclude<Pending, null>) {
    setDialogError(null);
    setNotice(null);
    setActionError(null);
    setPending(which);
  }

  function confirm() {
    if (!pending || submitting.current) return; // ignore a second tap while saving
    submitting.current = true;
    const doing = pending;
    setArchived.mutate(
      { tripId: trip.id, archived: doing === 'archive', expectedVersion: trip.version },
      {
        onSuccess: () => {
          submitting.current = false;
          setPending(null);
          setNotice(doing === 'archive' ? 'Trip archived.' : 'Trip restored.');
        },
        onError: (e) => {
          submitting.current = false;
          // A connection problem can simply be retried from the same dialog. Everything else
          // (someone changed the trip, your rights changed...) closes it and explains on the page.
          if (e.kind === 'network' || e.kind === 'unknown') {
            setDialogError(e.message);
          } else {
            setPending(null);
            setActionError(e);
          }
        },
      },
    );
  }

  const customCover = useTripCoverUrl(trip.coverImagePath).data ?? null;
  const bundledCover = photoFor(sceneFor(trip.id, `${trip.destination} ${trip.name}`), trip.id, isCoverKey(trip.coverKey) ? trip.coverKey : undefined);
  const params = useLocalSearchParams<{ tab?: string | string[] }>();
  const tab = parseTab(Array.isArray(params.tab) ? params.tab[0] : params.tab);
  // The tab lives in the address (?tab=members) so a link opens it directly, but changing tabs REPLACES the address entry: Back leaves the trip, it does not step through tabs.
  const setTab = (t: TripTab) => router.setParams({ tab: t === 'overview' ? undefined : t });
  const canEditCover = isAdmin && !archived;

  return (
    <>
      {/* the cover: tap it to see the whole picture full screen (pinch or double tap to zoom). 16:9 like the crop frame, so an uploaded photo is not cut off. */}
      <CoverPhotoControls trip={trip} canEdit={canEditCover}>
      <Pressable testID="trip-cover-open" role="button" aria-label="View cover photo" onPress={() => setCoverOpen(true)}>
        <TripPhoto
          scene={sceneFor(trip.id, `${trip.destination} ${trip.name}`)}
          seed={trip.id}
          slug={isCoverKey(trip.coverKey) ? trip.coverKey : undefined}
          customUri={customCover}
          height={mode === 'desktop' ? 260 : 190}
          aspect={16 / 9}
          maxHeight={mode === 'desktop' ? 320 : 260}
          radiusAll={radius.xl}
          scrim={false}
          testID="trip-cover"
        >
          <View style={{ position: 'absolute', left: spacing.md, top: spacing.md - 4 }}>
            <PhaseBadge phase={phase} />
          </View>
        </TripPhoto>
      </Pressable>
      </CoverPhotoControls>
      <ImageViewer
        testID="cover-viewer"
        visible={coverOpen}
        onClose={() => setCoverOpen(false)}
        source={customCover ? { uri: customCover } : bundledCover?.source ?? null}
        label={`Cover photo for ${trip.name}`}
              />

      {/* Trip identity: its own card BELOW the cover (no overlap), with the same gap as every other block. */}
      <Card>
        <View style={{ gap: 2 }}>
          <AppText variant="title" testID="trip-title" style={{ fontSize: 22, lineHeight: 28 }}>
            {trip.name}
          </AppText>
          <AppText tone="secondary" testID="trip-destination">
            {trip.destination}
          </AppText>
          {trip.destinationAddress && trip.destinationAddress !== trip.destination ? (
            <AppText variant="small" tone="secondary" testID="trip-destination-address">
              {trip.destinationAddress}
            </AppText>
          ) : null}
        </View>
        <View style={{ height: 1, backgroundColor: colors.border }} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: spacing.sm, rowGap: 2 }}>
          <AppText style={{ fontWeight: '600' }} testID="trip-dates">
            {formatDateRange(trip.startDate, trip.endDate)}
          </AppText>
          {lengthDays !== null && (
            <AppText variant="small" tone="secondary" testID="trip-length">
              {`· ${daysLabel(lengthDays)}`}
            </AppText>
          )}
        </View>
      </Card>

      {archived && (
        <Banner kind="info" testID="trip-archived">
          This trip is archived.
        </Banner>
      )}

      <UnderlineTabs<TripTab> label="Trip sections" options={TAB_OPTIONS} value={tab} onChange={setTab} testIDPrefix="trip-tab" />

      {notice && (
        <Banner kind="success" testID="trip-notice">
          {notice}
        </Banner>
      )}

      {actionError && (
        <Card>
          <Banner kind="error" testID="trip-action-error">
            {actionError.message}
          </Banner>
          <Button testID="trip-reload" label="Reload latest" variant="secondary" onPress={() => { setActionError(null); reload(); }} />
        </Card>
      )}

      {tab === 'overview' && <ExpensesCard details={details} userId={userId} />}

      {tab === 'members' && <PeopleCard details={details} userId={userId} reload={reload} onLeft={() => router.replace('/')} showLeave={false} />}

      {tab === 'plan' && <PlanHub details={details} />}

      {tab === 'about' && (
        <>
          <Card>
            <AppText variant="heading">About this trip</AppText>
            <Field label="Destination" testID="trip-about-destination" value={trip.destinationAddress && trip.destinationAddress !== trip.destination ? `${trip.destination} (${trip.destinationAddress})` : trip.destination} />
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <View style={{ flex: 1 }}>
                <Field label="Dates" testID="trip-about-dates" value={formatDateRange(trip.startDate, trip.endDate)} />
              </View>
              <View style={{ flex: 1 }}>
                <Field label="Duration" testID="trip-about-length" value={lengthDays !== null ? daysLabel(lengthDays) : 'Not available'} muted={lengthDays === null} />
              </View>
            </View>
            <Field label="Description" testID="trip-description" value={trip.description ?? 'No description'} muted={trip.description === null} />
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <View style={{ flex: 1 }}>
                <Field label="Budget" testID="trip-budget" value={trip.budgetMinor !== null ? formatMoney(trip.budgetMinor, trip.currency) : 'No budget set'} muted={trip.budgetMinor === null} />
              </View>
              <View style={{ flex: 1 }}>
                <Field label="Currency" testID="trip-currency" value={trip.currency} />
              </View>
            </View>
            {isAdmin ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {!archived ? (
                  <>
                    <Button testID="trip-edit" label="Edit trip" variant="secondary" size="sm" onPress={() => router.push(`/trips/${trip.id}/edit`)} />
                    <Button testID="trip-archive" label="Archive trip" variant="ghost" size="sm" onPress={() => openDialog('archive')} />
                  </>
                ) : (
                  <Button testID="trip-restore" label="Restore trip" variant="secondary" size="sm" onPress={() => openDialog('restore')} />
                )}
                <DeleteTripSection trip={trip} isAdmin={isAdmin} onArchive={() => openDialog('archive')} />
              </View>
            ) : (
              <AppText variant="small" tone="secondary" testID="trip-members-note">
                Only trip admins can edit, archive or restore this trip.
              </AppText>
            )}
          </Card>
          <Card>
            <AppText variant="heading">Your place on this trip</AppText>
            <AppText variant="small" tone="secondary" testID="trip-creator">
              {details.members.some((m) => m.userId === userId && m.userId === details.trip.createdBy) ? 'Created by you' : details.creatorName ? `Created by ${details.creatorName}` : 'Created by a former member'}
            </AppText>
            <LeaveTripSection details={details} userId={userId} onLeft={() => router.replace('/')} />
          </Card>
        </>
      )}

      <ConfirmDialog
        visible={pending !== null}
        title={pending === 'restore' ? 'Restore this trip?' : 'Archive this trip?'}
        message={
          pending === 'restore'
            ? `Restore "${trip.name}"? It returns to your active trips, in the group its dates belong to. Nothing else about the trip changes.`
            : `Archive "${trip.name}"? It leaves your active trips. Nothing is deleted: history and expenses are kept, and you can restore it later.`
        }
        confirmLabel={pending === 'restore' ? 'Restore trip' : 'Archive trip'}
        busy={setArchived.isPending}
        error={dialogError}
        onConfirm={confirm}
        onCancel={() => setPending(null)}
      />
    </>
  );
}

function Field({ label, value, testID, muted = false }: { label: string; value: string; testID: string; muted?: boolean }) {
  return (
    <View style={{ gap: 2 }}>
      <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
      <AppText tone={muted ? 'secondary' : 'primary'} testID={testID}>
        {value}
      </AppText>
    </View>
  );
}
