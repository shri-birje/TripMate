import { useState, type ReactNode } from 'react';
import { Image, View } from 'react-native';
import { photoFor, type PhotoSlug } from '../lib/photoCatalog';
import { SceneKind, TripScene } from './TripScene';

/** A smooth bottom scrim: 40 thin slices on an ease curve (no gradient library needed; looks continuous), darkest at the bottom where text sits. */
const SCRIM_STEPS = Array.from({ length: 40 }, (_, i) => {
  const t = i / 39;
  return Number((0.7 * t * t * (3 - 2 * t)).toFixed(3));
});

/**
 * A bundled travel photograph with a legible scrim for text placed on it. It is DECORATION: hidden from screen readers (the trip's name and place are
 * always real text next to or on it) and never claims to show the trip's actual destination. If the picture cannot be shown, the illustrated scene
 * that TripMate used before takes its place, so a card is never blank or broken.
 *
 * `children` are laid over the photo's lower part (title, chips); the scrim is what keeps them readable in light and dark.
 */
export function TripPhoto({
  scene,
  seed,
  height,
  radiusTop = 0,
  radiusAll = 0,
  slug,
  scrim = true,
  customUri = null,
  aspect,
  maxHeight,
  children,
  testID,
}: {
  scene: SceneKind;
  seed: string;
  height: number;
  radiusTop?: number;
  radiusAll?: number;
  slug?: PhotoSlug;
  scrim?: boolean;
  /** A member-uploaded cover (a signed link). Shown instead of the bundled photo; if it cannot be loaded the bundled one is used, so a cover is never blank. */
  customUri?: string | null;
  /** Width / height of the frame (for example 16 / 9). When set, the height follows the width (capped by maxHeight) instead of `height`. */
  aspect?: number;
  maxHeight?: number;
  children?: ReactNode;
  testID?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [customFailed, setCustomFailed] = useState(false);
  const [customLoaded, setCustomLoaded] = useState(false);
  const custom = customUri && !customFailed ? customUri : null;
  const photo = photoFor(scene, seed, slug);
  const corner = { borderTopLeftRadius: radiusAll || radiusTop, borderTopRightRadius: radiusAll || radiusTop, borderBottomLeftRadius: radiusAll, borderBottomRightRadius: radiusAll };

  return (
    <View testID={testID} style={{ width: '100%', ...(aspect ? { aspectRatio: aspect, maxHeight } : { height }), overflow: 'hidden', backgroundColor: '#2A3A2F', ...corner }}>
      {custom ? (
        <Image
          testID={testID ? `${testID}-custom` : undefined}
          source={{ uri: custom }}
          accessibilityIgnoresInvertColors
          aria-hidden
          resizeMode="cover"
          onLoad={() => setCustomLoaded(true)}
          onError={() => setCustomFailed(true)}
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', opacity: customLoaded ? 1 : 0 }}
        />
      ) : null}
      {custom && customLoaded ? null : failed || !photo ? (
        <TripScene kind={scene} height={aspect ? 220 : height} radiusAll={radiusAll} radiusTop={radiusTop} />
      ) : (
        <Image
          source={!aspect && height <= 130 ? photo.thumb : photo.source}
          accessibilityIgnoresInvertColors
          aria-hidden
          resizeMode="cover"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', opacity: loaded ? 1 : 0 }}
        />
      )}
      {scrim && (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '70%' }}>
          {SCRIM_STEPS.map((a, i) => (
            <View key={i} style={{ flex: 1, backgroundColor: `rgba(10,16,10,${a})` }} />
          ))}
        </View>
      )}
      {children}
    </View>
  );
}
