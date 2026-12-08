import { useRef, useState } from 'react';
import { View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { spacing } from '../../theme/tokens';
import { useAvatarMutations } from './avatarApi';
import { kilobytes } from './avatarService';
import { pickAndPrepareAvatar } from './pickPhoto';

/** A fresh unique name for each upload (a version-4 style id), so a replaced photo is never served stale from a cache. */
function newName(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID().toLowerCase();
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

/**
 * Choose, change or remove the profile photo. The photo is picked, cropped to a square and compressed on this device first; only that small
 * JPEG is uploaded. If anything fails the old photo stays and a plain sentence says what happened.
 */
export function PhotoControls({ path }: { path: string | null }) {
  const { set, clear } = useAvatarMutations();
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const busy = useRef(false);

  async function choose() {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    setPreparing(true);
    try {
      const r = await pickAndPrepareAvatar();
      if (!r.ok) {
        if (r.problem !== 'cancelled') setMessage({ kind: 'error', text: r.message });
        return;
      }
      await set.mutateAsync({ jpeg: r.jpeg, uniqueName: newName(), previousPath: path });
      setMessage({ kind: 'success', text: `Photo saved (${kilobytes(r.bytes)}).` });
    } catch (e) {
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
      await clear.mutateAsync({ currentPath: path });
      setMessage({ kind: 'success', text: 'Photo removed.' });
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
    } finally {
      busy.current = false;
    }
  }

  return (
    <View style={{ alignItems: 'center', gap: spacing.xs, alignSelf: 'stretch' }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm }}>
        <View style={{ minWidth: 140, maxWidth: '100%' }}>
          <Button testID="photo-choose" label={path ? 'Change photo' : 'Add a photo'} variant="ghost" loading={preparing || set.isPending} onPress={() => void choose()} />
        </View>
        {path && (
          <View style={{ minWidth: 140, maxWidth: '100%' }}>
            <Button testID="photo-remove" label="Remove photo" variant="ghost" loading={clear.isPending} onPress={() => void remove()} />
          </View>
        )}
      </View>
      {message && (
        <Banner kind={message.kind === 'error' ? 'error' : 'success'} testID={message.kind === 'error' ? 'photo-error' : 'photo-notice'}>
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
