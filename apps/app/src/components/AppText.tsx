import { Children, type ReactNode } from 'react';
import { Text, type TextProps } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { fontSize } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { useSurface } from './Surface';

type Variant = 'display' | 'title' | 'heading' | 'subheading' | 'body' | 'small' | 'eyebrow';
type Tone = 'primary' | 'secondary' | 'brand' | 'error' | 'ok' | 'warn' | 'accent';

interface Props extends TextProps {
  variant?: Variant;
  tone?: Tone;
}

const SIZE: Record<
  Variant,
  { fontSize: number; fontWeight: '400' | '600' | '700'; lineHeight: number; fontFamily?: string | undefined; letterSpacing?: number; textTransform?: 'uppercase' }
> = {
  display: { fontSize: 44, fontWeight: '600', lineHeight: 50, fontFamily: fontFamily.display, letterSpacing: -0.8 },
  title: { fontSize: 24, fontWeight: '600', lineHeight: 32, fontFamily: fontFamily.heading, letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '600', lineHeight: 24, fontFamily: fontFamily.heading, letterSpacing: -0.2 },
  subheading: { fontSize: 15, fontWeight: '600', lineHeight: 21, fontFamily: fontFamily.heading },
  body: { fontSize: fontSize.body, fontWeight: '400', lineHeight: 22, fontFamily: fontFamily.body },
  small: { fontSize: fontSize.small, fontWeight: '400', lineHeight: 18, fontFamily: fontFamily.body },
  eyebrow: { fontSize: 11, fontWeight: '600', lineHeight: 15, fontFamily: fontFamily.body, letterSpacing: 1.1, textTransform: 'uppercase' },
};

/** The text of a node, when it is plain text (used only to recognise a money amount). */
const plain = (n: ReactNode): string => Children.toArray(n).map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : '')).join('');
/** A money amount such as ₹18,900 or USD 12.50. Amounts never use the editorial serif (its old-style figures sit unevenly); they use the sans with even-width figures. */
const MONEY = /[₹$€£¥]\s?\d|\b[A-Z]{3}\s\d|^[\d.,%\s]+$/; // an amount, or a bare number

/** All text goes through this so size, weight, font and colour stay consistent and follow the theme. */
export function AppText({ variant = 'body', tone = 'primary', style, children, ...rest }: Props) {
  const { colors } = useTheme();
  const onSurface = useSurface() === 'surface';
  const color = {
    primary: colors.textPrimary,
    secondary: onSurface ? colors.textSecondaryOnSurface : colors.textSecondary,
    brand: colors.primaryText,
    error: onSurface ? colors.statusErrorOnSurface : colors.statusError,
    ok: onSurface ? colors.statusOkOnSurface : colors.statusOk,
    warn: onSurface ? colors.statusWarnOnSurface : colors.statusWarn,
    accent: colors.woodText,
  }[tone];
  // Money and bare numbers: even-width lining figures in every variant (alignment in lists and totals).
  const money = MONEY.test(plain(children));
  return (
    <Text {...rest} style={[SIZE[variant], money ? { fontFamily: fontFamily.body, fontVariant: ['tabular-nums', 'lining-nums'] } : null, { color }, style]}>
      {children}
    </Text>
  );
}
