import { ActivityIndicator, Pressable, Text } from 'react-native';
import { fontFamily } from '../theme/fonts';
import { fontSize, radius, spacing } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

interface Props {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  loading?: boolean;
  disabled?: boolean;
  testID?: string;
  /** md = 48 (default, forms and main actions), sm = 40 (compact secondary actions; still a comfortable target). */
  size?: 'md' | 'sm';
}

export function Button({ label, onPress, variant = 'primary', loading = false, disabled = false, testID, size = 'md' }: Props) {
  const { colors } = useTheme();
  const inactive = disabled || loading;
  // Primary = solid lagoon; secondary = outlined on the surface (clearly less prominent); ghost = text only.
  const textColor = variant === 'primary' ? colors.onPrimary : variant === 'secondary' ? colors.textPrimary : colors.primaryText;

  return (
    <Pressable
      testID={testID}
      onPress={inactive ? undefined : onPress}
      disabled={inactive}
      role="button"
      aria-label={label}
      aria-disabled={inactive}
      aria-busy={loading}
      style={(state) => {
        const { pressed } = state;
        const hovered = (state as { hovered?: boolean }).hovered === true;
        const solid = variant === 'primary';
        const background = solid ? colors.primary : variant === 'secondary' ? (hovered || pressed ? colors.surface2 : colors.surface) : hovered || pressed ? colors.surface2 : 'transparent';
        return {
          minHeight: size === 'sm' ? 40 : 48, // comfortable touch target
          paddingHorizontal: size === 'sm' ? spacing.md - 2 : spacing.md + 4,
          borderRadius: radius.md,
          backgroundColor: background,
          borderWidth: variant === 'secondary' ? 1 : 0,
          borderColor: colors.border,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: spacing.sm,
          opacity: inactive ? 0.5 : solid && (hovered || pressed) ? 0.9 : 1,
          transform: [{ scale: pressed && !inactive ? 0.985 : 1 }],
          // web: eased hover and press (ignored on phones)
          ...({ transitionProperty: 'background-color, opacity, transform', transitionDuration: '140ms' } as object),
        };
      }}
    >
      {loading && <ActivityIndicator color={textColor} />}
      <Text style={{ color: textColor, fontSize: size === 'sm' ? fontSize.small + 1 : fontSize.body, fontWeight: '600', fontFamily: fontFamily.body }}>{label}</Text>
    </Pressable>
  );
}
