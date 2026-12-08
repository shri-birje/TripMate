import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { AppText } from '../../components/AppText';
import { Brand } from '../../components/Brand';
import { focusRing } from '../../components/focusRing';
import { InfoLink } from '../../components/InfoLink';
import { useInfoLink, type InfoPageSlug } from '../../lib/publicSite';
import { SurfaceContext } from '../../components/Surface';
import { ThemeSwitch } from '../../components/ThemeSwitch';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

/** Width of the website's content column, and the breakpoints its layout uses. */
export const SITE_MAX = 1200;
export const useSiteWidth = () => {
  const { width } = useWindowDimensions();
  return { width, wide: width >= 900, medium: width >= 640 };
};

export { Brand };

export type SiteLink = { label: string; onPress?: () => void; testID: string; /** An information page: opened through the shared public-page rule (new tab / device browser / in-app fallback). */ page?: InfoPageSlug };

const focused = (st: unknown) => (st as { focused?: boolean }).focused;

/**
 * The website header: brand, section links, the appearance switch, Sign in and Get started. When the row would not fit (below 1060 px) the
 * links, Sign in and the appearance switch fold into a Menu button (Escape closes it and returns focus to the button). Get started stays in
 * the bar down to 360 px and is always in the menu as well.
 */
export function SiteHeader({ links }: { links: SiteLink[] }) {
  const router = useRouter();
  const infoLink = useInfoLink();
  const { colors } = useTheme();
  const { width } = useSiteWidth();
  const full = width >= 1060;
  const tiny = width < 400;
  const showCta = width >= 360;
  const [open, setOpen] = useState(false);
  const menuButton = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    if (!open || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        (menuButton.current as unknown as HTMLElement | null)?.focus?.();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    if (full) setOpen(false);
  }, [full]);
  const ring = (st: unknown, c = colors.primaryText) => focusRing(focused(st), c);
  const linkProps = (l: SiteLink) => {
    if (!l.page) return { onPress: l.onPress, 'aria-label': l.label };
    const p = infoLink(l.page);
    return { ...p, 'aria-label': p.href ? `${l.label} (opens in a new tab)` : l.label };
  };
  const menuItems: SiteLink[] = [...links, { label: 'Sign in', testID: 'site-login', onPress: () => router.push('/sign-in') }, { label: 'Get started', testID: 'site-signup', onPress: () => router.push('/sign-up') }];
  return (
    <View style={{ width: '100%', borderBottomWidth: 1, borderBottomColor: colors.border }} role="banner">
      <View style={{ width: '100%', maxWidth: SITE_MAX, alignSelf: 'center', paddingHorizontal: tiny ? spacing.md : spacing.lg, paddingVertical: spacing.sm + 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
          <Pressable role="link" aria-label="TripMate home" onPress={() => router.replace('/welcome')} testID="site-brand" style={(st) => ({ minHeight: 44, justifyContent: 'center', borderRadius: radius.md, ...ring(st) })}>
            <Brand size={full ? 'big' : 'normal'} />
          </Pressable>
          {full && (
            <View role="navigation" aria-label="Site" style={{ flexDirection: 'row', gap: spacing.sm }}>
              {links.map((l) => (
                <Pressable key={l.testID} testID={l.testID} {...linkProps(l)} role="link" style={(st) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm + 2, borderRadius: radius.md, ...ring(st) })}>
                  <AppText style={{ fontWeight: '600' }}>{l.label}</AppText>
                </Pressable>
              ))}
            </View>
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            {full && <ThemeSwitch />}
            {full && (
              <Pressable testID="site-login" role="link" aria-label="Sign in" onPress={() => router.push('/sign-in')} style={(st) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md, ...ring(st) })}>
                <AppText style={{ fontWeight: '700' }}>Sign in</AppText>
              </Pressable>
            )}
            {showCta && (
              <Pressable
                testID="site-signup"
                role="link"
                aria-label="Get started"
                onPress={() => router.push('/sign-up')}
                style={(st) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: tiny ? spacing.sm + 4 : spacing.md, borderRadius: radius.md, backgroundColor: colors.primary, ...ring(st, colors.onPrimary) })}
              >
                <AppText style={{ fontWeight: '700', color: colors.onPrimary }}>Get started</AppText>
              </Pressable>
            )}
            {!full && (
              <Pressable
                ref={menuButton}
                testID="site-menu"
                role="button"
                aria-label={open ? 'Close menu' : 'Menu'}
                aria-expanded={open}
                aria-controls="site-menu-list"
                onPress={() => setOpen((v) => !v)}
                style={(st) => ({ minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: spacing.sm, borderRadius: radius.md, ...ring(st) })}
              >
                <View style={{ gap: 4 }}>
                  {[0, 1, 2].map((i) => (
                    <View key={i} style={{ width: 18, height: 2, borderRadius: 1, backgroundColor: colors.textPrimary, opacity: open && i === 1 ? 0 : 1 }} />
                  ))}
                </View>
                {!tiny && <AppText style={{ fontWeight: '700' }}>{open ? 'Close' : 'Menu'}</AppText>}
              </Pressable>
            )}
          </View>
        </View>
        {!full && open && (
          <View role="navigation" aria-label="Site" nativeID="site-menu-list" testID="site-menu-list" style={{ marginTop: spacing.sm, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.sm }}>
            {menuItems.map((l) => {
              const props = linkProps(l);
              return (
                <Pressable
                  key={l.testID}
                  testID={`${l.testID}-menu`}
                  {...props}
                  onPress={() => {
                    setOpen(false);
                    props.onPress?.();
                  }}
                  role="link"
                  style={(st) => ({ minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md, ...ring(st) })}
                >
                  <AppText style={{ fontWeight: '600' }}>{l.label}</AppText>
                </Pressable>
              );
            })}
            <View style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
                Appearance
              </AppText>
              <ThemeSwitch idPrefix="site-theme-menu" />
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * A slim top bar for the sign-in, sign-up and information pages: brand on the left, the appearance switch on the right (unless `showTheme` is false).
 * `maxWidth` lets a document page align the brand with its own text column; the brand button has room above and below so the mark is never clipped.
 */
export function SiteTopBar({ right, showTheme = true, maxWidth = SITE_MAX }: { right?: ReactNode; showTheme?: boolean; maxWidth?: number }) {
  const router = useRouter();
  return (
    <View role="banner" style={{ width: '100%', }}>
      <View style={{ width: '100%', maxWidth, alignSelf: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
        <Pressable role="link" aria-label="TripMate home" onPress={() => router.replace('/')} testID="site-brand" style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 4, paddingRight: spacing.sm, overflow: 'visible' }}>
          <Brand />
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          {right}
          {showTheme && <ThemeSwitch />}
        </View>
      </View>
    </View>
  );
}

function FooterLink({ label, page, onPress, testID }: { label: string; page?: InfoPageSlug; onPress?: () => void; testID: string }) {
  const { colors } = useTheme();
  const body = (
    <AppText tone="secondary" style={{ paddingVertical: 6 }}>
      {label}
    </AppText>
  );
  if (page) {
    return (
      <InfoLink page={page} label={label} testID={testID}>
        {body}
      </InfoLink>
    );
  }
  return (
    <Pressable testID={testID} onPress={onPress} role="link" aria-label={label} style={(st) => ({ minHeight: 32, justifyContent: 'center', ...focusRing(focused(st), colors.primaryText) })}>
      {body}
    </Pressable>
  );
}

/** The footer. Links to company and legal pages go to clearly marked draft pages; no contact details are invented. */
export function SiteFooter({ onFeatures, onHow }: { onFeatures?: () => void; onHow?: () => void }) {
  const { colors } = useTheme();
  const { wide, medium } = useSiteWidth();
  const col = (title: string, children: ReactNode) => (
    <View style={{ gap: 2, minWidth: 150 }} role="navigation" aria-label={title}>
      <AppText variant="small" style={{ fontWeight: '700', marginBottom: spacing.xs }}>
        {title}
      </AppText>
      {children}
    </View>
  );
  return (
    // A full-width band of its own: the deeper tonal surface plus a hairline on top, so it never reads as the end of the panel above it.
    <View style={{ backgroundColor: colors.surface2, width: '100%', borderTopWidth: 1, borderTopColor: colors.border }} role="contentinfo" testID="site-footer">
      <SurfaceContext.Provider value="surface">
      <View style={{ width: '100%', maxWidth: SITE_MAX, alignSelf: 'center', padding: spacing.lg, paddingTop: spacing.xl, gap: spacing.lg }}>
        <View style={{ flexDirection: wide ? 'row' : 'column', justifyContent: 'space-between', gap: spacing.xl }}>
          <View style={{ gap: spacing.sm, maxWidth: 320 }}>
            <Brand size="big" />
            <AppText tone="secondary">Track, split and understand the costs of solo and group trips.</AppText>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: medium ? spacing.xl * 2 : spacing.xl, rowGap: spacing.lg }}>
            {col(
              'Product',
              <>
                <FooterLink testID="footer-features" label="Features" onPress={onFeatures ?? (() => {})} />
                <FooterLink testID="footer-how" label="How it works" onPress={onHow ?? (() => {})} />
              </>,
            )}
            {col(
              'About',
              <>
                <FooterLink testID="footer-about" label="About" page="about" />
                <FooterLink testID="footer-help" label="Help Center" page="help" />
                <FooterLink testID="footer-photo-credits" label="Photo credits" page="photo-credits" />
              </>,
            )}
            {col(
              'Legal',
              <>
                <FooterLink testID="footer-terms" label="Terms and Conditions" page="terms" />
                <FooterLink testID="footer-privacy" label="Privacy Policy" page="privacy" />
              </>,
            )}
          </View>
        </View>
        <AppText variant="small" tone="secondary" testID="footer-note">
          About, Terms and Privacy pages are drafts until they are approved. Details marked [TO BE SUPPLIED] are not decided.
        </AppText>
      </View>
      </SurfaceContext.Provider>
    </View>
  );
}

export function SectionHeading({ eyebrow, title, align = 'center', lead }: { eyebrow: string; title: string; align?: 'center' | 'left'; lead?: string }) {
  const { wide } = useSiteWidth();
  return (
    <View style={{ gap: spacing.sm, alignItems: align === 'center' ? 'center' : 'flex-start', marginBottom: spacing.xl }}>
      <AppText variant="eyebrow" tone="accent">
        {eyebrow}
      </AppText>
      <AppText variant="display" role="heading" aria-level={2} style={{ fontSize: wide ? 40 : 30, lineHeight: wide ? 46 : 36, textAlign: align, maxWidth: 720 }}>
        {title}
      </AppText>
      {lead ? (
        <AppText tone="secondary" style={{ fontSize: 18, lineHeight: 27, textAlign: align, maxWidth: 640 }}>
          {lead}
        </AppText>
      ) : null}
    </View>
  );
}
