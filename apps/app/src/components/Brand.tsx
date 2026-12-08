import { View } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { useTheme } from '../theme/ThemeProvider';
import { spacing } from '../theme/tokens';
import { AppText } from './AppText';

/** The TripMate mark: a teal leaf-shaped pin with a terracotta dot. Decorative; the wordmark carries the name. */
export function BrandMark({ size = 22 }: { size?: number }) {
  const { colors } = useTheme();
  return (
    <View aria-hidden style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: size * 0.9, height: size * 0.9, borderTopLeftRadius: size / 2, borderTopRightRadius: size / 2, borderBottomRightRadius: size / 2, borderBottomLeftRadius: size * 0.14, backgroundColor: colors.primary, transform: [{ rotate: '-45deg' }] }} />
      <View style={{ position: 'absolute', width: size * 0.26, height: size * 0.26, borderRadius: size, backgroundColor: colors.wood }} />
    </View>
  );
}

/** Mark plus the Fraunces wordmark (display face is for the wordmark and landing headings only). */
export function Brand({ size = 'normal' }: { size?: 'normal' | 'big' }) {
  const big = size === 'big';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <BrandMark size={big ? 28 : 22} />
      <AppText tone="brand" style={{ fontFamily: fontFamily.display, fontWeight: '600', fontSize: big ? 26 : 21, lineHeight: big ? 32 : 26, letterSpacing: -0.4 }}>
        TripMate
      </AppText>
    </View>
  );
}
