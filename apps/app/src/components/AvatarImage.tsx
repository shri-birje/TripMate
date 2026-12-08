import { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { Avatar } from './Avatar';
import { signedAvatarUrl } from '../features/profile/avatarApi';

/**
 * A person's photo when they have one, otherwise the initial (the existing Avatar). The photo comes from a short-lived signed link that is
 * fetched for this view only: it is never saved, and when the person may not see the photo (a stranger, a former member, a signed-out view)
 * the policy refuses and the initial is shown instead. Nothing here ever shows a broken image.
 */
export function AvatarImage({ name, path, size = 40, testID }: { name?: string | null; path?: string | null; size?: number; testID?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (!path) return;
    void signedAvatarUrl(path).then((u) => {
      if (live) setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [path]);
  if (!path || !url) return <Avatar name={name} size={size} testID={testID} />;
  return (
    <View testID={testID} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden' }}>
      <Image source={{ uri: url }} style={{ width: size, height: size }} resizeMode="cover" onError={() => setUrl(null)} />
    </View>
  );
}
