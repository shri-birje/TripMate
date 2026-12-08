import { View } from 'react-native';
import { radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { AppText } from './AppText';

interface Props {
  kind: 'error' | 'success' | 'info';
  children: string;
  testID?: string;
}

/** A small round status mark ("!" for problems, a tick for success, "i" for info), drawn with shapes so it adds no text: meaning never rests on colour alone. */
export function StatusGlyph({ kind, color, size = 18 }: { kind: 'error' | 'success' | 'info'; color: string; size?: number }) {
  const bar = (w: number, h: number, extra: object = {}) => ({ position: 'absolute' as const, width: w, height: h, borderRadius: w / 2, backgroundColor: color, ...extra });
  const c = size / 2;
  return (
    <View aria-hidden style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: color }}>
      {kind === 'success' ? (
        <>
          <View style={bar(1.8, size * 0.28, { left: c - 5.2, top: c - 1.2, transform: [{ rotate: '-45deg' }] })} />
          <View style={bar(1.8, size * 0.5, { left: c + 0.8, top: c - 5.2, transform: [{ rotate: '45deg' }] })} />
        </>
      ) : kind === 'error' ? (
        <>
          <View style={bar(2, size * 0.38, { left: c - 2.75, top: size * 0.17 })} />
          <View style={bar(2.4, 2.4, { left: c - 2.95, top: size * 0.64 })} />
        </>
      ) : (
        <>
          <View style={bar(2.4, 2.4, { left: c - 2.95, top: size * 0.17 })} />
          <View style={bar(2, size * 0.38, { left: c - 2.75, top: size * 0.42 })} />
        </>
      )}
    </View>
  );
}

/** A short message box: a tonal block with a coloured edge. Errors are announced to screen readers straight away. */
export function Banner({ kind, children, testID }: Props) {
  const { colors } = useTheme();
  const accent = kind === 'error' ? colors.statusError : kind === 'success' ? colors.statusOk : colors.primaryText;
  const textColor = kind === 'error' ? colors.statusErrorOnSurface : kind === 'success' ? colors.statusOkOnSurface : colors.primaryText;
  return (
    <View
      testID={testID}
      role={kind === 'error' ? 'alert' : undefined}
      aria-live={kind === 'error' ? 'assertive' : 'polite'}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: spacing.sm + 2,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.border,
        borderLeftWidth: 4,
        borderLeftColor: accent,
        backgroundColor: colors.surface2,
      }}
    >
      <View style={{ paddingTop: 1 }}>
        <StatusGlyph kind={kind} color={textColor} />
      </View>
      <AppText variant="small" style={{ color: textColor, fontWeight: '600', flex: 1 }}>
        {children}
      </AppText>
    </View>
  );
}
