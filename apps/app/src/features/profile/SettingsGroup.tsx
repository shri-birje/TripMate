import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import { SurfaceContext } from '../../components/Surface';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

/** A titled group of rows on one bordered white panel (a native-style settings group). Shared by Profile and Settings. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.xs + 2 }}>
      <AppText variant="eyebrow" tone="secondary" role="heading" style={{ marginLeft: spacing.xs }}>
        {title}
      </AppText>
      <SurfaceContext.Provider value="surface">
        <View style={{ backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>{children}</View>
      </SurfaceContext.Provider>
    </View>
  );
}

/** One tappable settings row: label, optional quiet detail, chevron. At least 52 points tall. */
export function Row({ label, detail, onPress, divider = false, testID, link }: { label: string; detail?: string; onPress: () => void; divider?: boolean; testID?: string; link?: { href?: string | undefined; hrefAttrs?: object | undefined } }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      {...(link?.href ? ({ href: link.href, hrefAttrs: link.hrefAttrs } as object) : {})}
      role="link"
      aria-label={detail ? `${label}. ${detail}` : link?.href ? `${label} (opens in a new tab)` : label}
      style={(state) => ({
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm + 2,
        borderTopWidth: divider ? 1 : 0,
        borderTopColor: colors.border,
        backgroundColor: state.pressed || (state as { hovered?: boolean }).hovered ? colors.surface2 : 'transparent',
      })}
    >
      <View style={{ flex: 1 }}>
        <AppText style={{ fontWeight: '600' }}>{label}</AppText>
        {detail ? (
          <AppText variant="small" tone="secondary">
            {detail}
          </AppText>
        ) : null}
      </View>
      <View style={{ transform: [{ rotate: '-90deg' }] }}>
        <Icon name="chevron" color={colors.textSecondaryOnSurface} size={20} />
      </View>
    </Pressable>
  );
}
