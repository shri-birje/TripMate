import { Image, View } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { spacing } from '../theme/tokens';
import { AppText } from './AppText';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const markImage = require('../../assets/brand/mark-128.png') as number;

/** The TripMate mark: a suitcase with a location pin (assets/brand/mark.svg). Decorative; the wordmark carries the name. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <View aria-hidden style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Image source={markImage} accessibilityElementsHidden alt="" style={{ width: size, height: size * 0.9 }} resizeMode="contain" />
    </View>
  );
}

/** Mark plus the Fraunces wordmark (display face is for the wordmark and landing headings only). */
export function Brand({ size = 'normal' }: { size?: 'normal' | 'big' }) {
  const big = size === 'big';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <BrandMark size={big ? 32 : 26} />
      <AppText tone="brand" style={{ fontFamily: fontFamily.display, fontWeight: '600', fontSize: big ? 26 : 21, lineHeight: big ? 32 : 26, letterSpacing: -0.4 }}>
        TripMate
      </AppText>
    </View>
  );
}
