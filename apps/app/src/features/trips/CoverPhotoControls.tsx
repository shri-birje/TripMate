import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import type { TripDetails } from '@tripmate/core';
import { AnchoredMenu, MenuItem } from '../../components/AnchoredMenu';
import { Banner } from '../../components/Banner';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { PhotoCropModal } from '../../components/PhotoCropModal';
import { useToast } from '../../components/Toast';
import { COVER_OUT } from '../../lib/cropMath';
import { uniqueName } from '../../lib/uniqueName';
import { withTimeout } from '../../lib/withTimeout';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';
import { cropToJpeg, pickPhoto, type PickedPhoto } from '../profile/pickPhoto';
import { useCoverMutations } from './coverPhotoApi';
import { COVER_MAX_BYTES } from './coverPhotoService';

/** Preparing the picture (crop, compress) and sending it must each end: a stuck step shows a plain message and the previous cover stays. */
const PREPARE_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * The cover photograph and, for administrators of an active trip only, a small edit button on its bottom-right corner (Add / Change / Remove).
 * Tapping the cover itself still opens the viewer: the button is a separate target. Add or change: choose a photo, move and zoom it inside a wide
 * frame, press Done; only then is it cropped, compressed and uploaded. Cancelling, or any failure, keeps the current cover.
 */
export function CoverPhotoControls({ trip, canEdit, children }: { trip: TripDetails['trip']; canEdit: boolean; children: ReactNode }) {
  const toast = useToast();
  const { colors } = useTheme();
  const { set, clear } = useCoverMutations(trip.id);
  const [pending, setPending] = useState<PickedPhoto | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const busy = useRef(false);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const has = trip.coverImagePath !== null;

  async function choose() {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setPreparing(true);
    try {
      const r = await withTimeout(pickPhoto(), PREPARE_TIMEOUT_MS, 'Choosing the photo took too long. Please try again.');
      if (!r.ok) {
        if (r.problem !== 'cancelled') setError(r.message);
        return;
      }
      setPending(r.photo); // the adjustment screen opens; nothing is uploaded yet
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setPreparing(false);
      busy.current = false;
    }
  }

  async function save(rect: Parameters<typeof cropToJpeg>[1]) {
    if (!pending || busy.current) return;
    busy.current = true;
    setPreparing(true);
    try {
      const r = await withTimeout(cropToJpeg(pending, rect, COVER_OUT, COVER_MAX_BYTES), PREPARE_TIMEOUT_MS, 'Preparing the photo took too long. Your cover was not changed.');
      if (!r.ok) {
        setPending(null);
        setError(r.message);
        return;
      }
      await withTimeout(set.mutateAsync({ jpeg: r.jpeg, uniqueName: uniqueName() }), UPLOAD_TIMEOUT_MS, 'The upload took too long. Check your connection and try again; your cover was not changed.');
      setPending(null);
      toast.show('Cover photo updated.');
    } catch (e) {
      setPending(null);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setPreparing(false);
      busy.current = false;
    }
  }

  async function remove() {
    if (busy.current) return;
    busy.current = true;
    setRemoveError(null);
    try {
      await withTimeout(clear.mutateAsync(), UPLOAD_TIMEOUT_MS, 'Removing the photo took too long. Please try again.');
      setConfirmRemove(false);
      toast.show('Photo removed.');
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      busy.current = false;
    }
  }

  return (
    <View style={{ gap: spacing.sm }} testID={canEdit ? 'cover-controls' : undefined}>
      <View>
        {children}
        {canEdit && (
          <Pressable
            ref={anchor}
            testID="cover-edit"
            role="button"
            aria-label={has ? 'Edit cover photo' : 'Add cover photo'}
            hitSlop={6}
            onPress={() => setMenu(true)}
            style={{
              position: 'absolute',
              right: spacing.sm + 2,
              bottom: spacing.sm + 2,
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: 'rgba(0,0,0,0.58)',
              borderWidth: 1,
              borderColor: 'rgba(255,255,255,0.55)',
            }}
          >
            <Icon name="edit" color="#FFFFFF" size={20} />
          </Pressable>
        )}
      </View>
      {error && (
        <Banner kind="error" testID="cover-error">
          {error}
        </Banner>
      )}
      <AnchoredMenu visible={menu} anchorRef={anchor} onClose={() => setMenu(false)} testID="cover-menu" label="Cover photo">
        <MenuItem
          testID="cover-choose"
          icon="edit"
          label={has ? 'Change photo' : 'Add photo'}
          onPress={() => {
            setMenu(false);
            void choose();
          }}
        />
        {has && (
          <MenuItem
            testID="cover-remove"
            icon="close"
            label="Remove photo"
            onPress={() => {
              setMenu(false);
              setRemoveError(null);
              setConfirmRemove(true);
            }}
          />
        )}
      </AnchoredMenu>
      <PhotoCropModal
        visible={pending !== null}
        uri={pending?.uri ?? null}
        width={pending?.width ?? 1}
        height={pending?.height ?? 1}
        shape="wide"
        title="Adjust the cover photo"
        busy={preparing || set.isPending}
        onCancel={() => setPending(null)}
        onDone={(rect) => void save(rect)}
      />
      <ConfirmDialog
        visible={confirmRemove}
        title="Remove the cover photo?"
        message="The trip goes back to an automatic scenic cover. The photo is deleted from TripMate."
        confirmLabel="Remove photo"
        busy={clear.isPending}
        error={removeError}
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      />
    </View>
  );
}
