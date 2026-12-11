import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Avatar } from '../../components/Avatar';
import { AvatarImage } from '../../components/AvatarImage';
import { ImageViewer } from '../../components/ImageViewer';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { spacing } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { signedAvatarUrl, useAvatarMutations } from './avatarApi';
import { AVATAR_MAX_BYTES } from './avatarService';
import { AVATAR_OUT } from '../../lib/cropMath';
import { uniqueName } from '../../lib/uniqueName';
import { withTimeout } from '../../lib/withTimeout';
import { PhotoCropModal } from '../../components/PhotoCropModal';
import { useToast } from '../../components/Toast';
import { cropToJpeg, pickPhoto, type PickedPhoto } from './pickPhoto';

const AVATAR_SIZE = 96;
/** Each step ends: a stuck crop or upload shows a plain message and the current photo stays. */
const PREPARE_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * The profile photo with its controls, the same on the website, Android and iOS: the photo (or the initial), a "+" badge on it, a labelled
 * Add/Change button and, when there is a photo, a Remove button. The badge and the button do the same thing.
 *
 * The photo is picked, then adjusted (move and zoom inside a round window) and confirmed with Done; only then is it cropped, compressed on this
 * device and uploaded as a small JPEG. Cancelling at any point uploads nothing and keeps the current photo. Picking asks for no
 * permission (the system photo picker shows only the chosen photo). If anything fails the old photo stays and a plain sentence says what happened;
 * cancelling the picker changes nothing and shows nothing.
 */
export function PhotoControls({ path, name }: { path: string | null; name?: string | null }) {
  const { set, clear } = useAvatarMutations();
  const { colors } = useTheme();
  const toast = useToast();
  const [message, setMessage] = useState<{ kind: 'error'; text: string } | null>(null);
  const [pending, setPending] = useState<PickedPhoto | null>(null);
  const [preparing, setPreparing] = useState(false);
  const busy = useRef(false);
  const working = preparing || set.isPending || clear.isPending;
  // the large view of the photo (tap the avatar): the same Add / Change / Remove actions, bigger
  const [viewing, setViewing] = useState(false);
  const [viewUrl, setViewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!viewing || !path) {
      setViewUrl(null);
      return;
    }
    let live = true;
    void signedAvatarUrl(path).then((u) => {
      if (live) setViewUrl(u);
    });
    return () => {
      live = false;
    };
  }, [viewing, path]);

  async function choose() {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    setPreparing(true);
    try {
      const r = await withTimeout(pickPhoto(), PREPARE_TIMEOUT_MS, 'Choosing the photo took too long. Please try again.');
      if (!r.ok) {
        if (r.problem !== 'cancelled') setMessage({ kind: 'error', text: r.message });
        return;
      }
      setPending(r.photo); // the adjustment screen opens; nothing is uploaded yet
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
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
      const r = await withTimeout(cropToJpeg(pending, rect, AVATAR_OUT, AVATAR_MAX_BYTES), PREPARE_TIMEOUT_MS, 'Preparing the photo took too long. Your photo was not changed.');
      if (!r.ok) {
        setPending(null);
        setMessage({ kind: 'error', text: r.message });
        return;
      }
      await withTimeout(set.mutateAsync({ jpeg: r.jpeg, uniqueName: uniqueName(), previousPath: path }), UPLOAD_TIMEOUT_MS, 'The upload took too long. Check your connection and try again; your photo was not changed.');
      setPending(null);
      toast.show('Profile photo updated.');
    } catch (e) {
      setPending(null);
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
    } finally {
      setPreparing(false);
      busy.current = false;
    }
  }

  async function remove() {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    try {
      await withTimeout(clear.mutateAsync({ currentPath: path }), UPLOAD_TIMEOUT_MS, 'Removing the photo took too long. Please try again.');
      toast.show('Photo removed.');
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
    } finally {
      busy.current = false;
    }
  }

  return (
    <View style={{ alignItems: 'center', gap: spacing.sm, alignSelf: 'stretch' }}>
      <View style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}>
        <Pressable testID="profile-avatar-open" role="button" aria-label="View profile photo" onPress={() => setViewing(true)} style={{ borderRadius: AVATAR_SIZE / 2 }}>
          <AvatarImage name={name} path={path} size={AVATAR_SIZE} testID="profile-avatar" />
        </Pressable>
        <Pressable
          testID="photo-edit-badge"
          accessibilityRole="button"
          accessibilityLabel={path ? 'Change profile photo' : 'Add a profile photo'}
          disabled={working}
          onPress={() => void choose()}
          hitSlop={8}
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.primary,
            borderWidth: 2,
            borderColor: colors.background,
            opacity: working ? 0.6 : 1,
          }}
        >
          <Icon name="plus" color={colors.onPrimary} size={18} />
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm }}>
        <View style={{ minWidth: 140, maxWidth: '100%' }}>
          <Button testID="photo-choose" label={path ? 'Change photo' : 'Add a photo'} variant="secondary" loading={preparing || set.isPending} onPress={() => void choose()} />
        </View>
        {path && (
          <View style={{ minWidth: 140, maxWidth: '100%' }}>
            <Button testID="photo-remove" label="Remove photo" variant="ghost" loading={clear.isPending} onPress={() => void remove()} />
          </View>
        )}
      </View>
      <ImageViewer
        testID="profile-photo-viewer"
        visible={viewing}
        onClose={() => setViewing(false)}
        source={viewUrl ? { uri: viewUrl } : null}
        label="Your profile photo"
        placeholder={<Avatar name={name} size={200} />}
        footer={
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm }}>
            <Button
              testID="viewer-photo-choose"
              variant="secondary"
              label={path ? 'Change photo' : 'Add a photo'}
              onPress={() => {
                setViewing(false);
                void choose();
              }}
            />
            {path && (
              <Button
                testID="viewer-photo-remove"
                variant="secondary"
                label="Remove photo"
                onPress={() => {
                  setViewing(false);
                  void remove();
                }}
              />
            )}
          </View>
        }
      />
      <PhotoCropModal
        visible={pending !== null}
        uri={pending?.uri ?? null}
        width={pending?.width ?? 1}
        height={pending?.height ?? 1}
        shape="circle"
        title="Adjust your photo"
        busy={preparing || set.isPending}
        onCancel={() => setPending(null)}
        onDone={(rect) => void save(rect)}
      />
      {message && (
        <Banner kind="error" testID="photo-error">
          {message.text}
        </Banner>
      )}
      {!message && !path && (
        <AppText variant="small" tone="secondary" style={{ textAlign: 'center' }} testID="photo-hint">
          Visible to people on your trips.
        </AppText>
      )}
    </View>
  );
}
