import { useRouter } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, View, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { focusRing } from '../../components/focusRing';
import { Icon, type IconName } from '../../components/Icon';
import { TripPhoto } from '../../components/TripPhoto';
import { fontFamily } from '../../theme/fonts';
import { useReducedMotion } from '../../theme/motion';
import { BalancesPreview, BudgetPreview, ExpensesPreview, HomePreview, InsightsPreview, PHONE_W, RepaymentsPreview } from '../../features/site/PhonePreviews';
import { SITE_MAX, SectionHeading, SiteFooter, SiteHeader, useSiteWidth } from '../../features/site/SiteParts';
import { FEATURES, NOT_DOING, NO_MONEY_NOTICE, PREVIEW_SCREENS, STEPS, type PreviewKey } from '../../features/site/siteContent';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

const PREVIEW: Record<PreviewKey, (p: { scale: number }) => ReactNode> = {
  trips: HomePreview,
  expenses: ExpensesPreview,
  balances: BalancesPreview,
  repayments: RepaymentsPreview,
  insights: InsightsPreview,
  budget: BudgetPreview,
};

/**
 * The landing page's screen switcher: underline tabs that wrap onto a second line on a narrow screen instead of scrolling, so every label
 * is always shown whole (no half-cut word at the edge). Same look as the app's tabs; one is selected at a time.
 */
function PreviewTabs({ value, onChange }: { value: PreviewKey; onChange: (k: PreviewKey) => void }) {
  const { colors } = useTheme();
  return (
    <View role="tablist" aria-label="App screen to preview" testID="preview-tab-tabs" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: spacing.xs }}>
      {PREVIEW_SCREENS.map((s) => {
        const on = s.key === value;
        return (
          <Pressable
            key={s.key}
            testID={`preview-tab-${s.key}`}
            role="tab"
            aria-selected={on}
            onPress={() => onChange(s.key)}
            style={(st) => ({ minHeight: 48, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.md, ...focusRing((st as { focused?: boolean }).focused, colors.primaryText) })}
          >
            <AppText style={{ fontSize: 15, fontWeight: on ? '700' : '500', color: on ? colors.primaryText : colors.textSecondary }}>{s.label}</AppText>
            {on && <View aria-hidden style={{ position: 'absolute', left: 10, right: 10, bottom: 0, height: 3, borderRadius: 2, backgroundColor: colors.primaryText }} />}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Splits a list into rows of `n`, so a grid can use flex rows that never overflow (percent widths plus gaps can, next to a scrollbar). */
function rows<T>(items: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

/**
 * The public landing page (signed-out web visitors). Separate from the app screens: it has its own header, sections and footer, and reads
 * no account data. Every claim on it is in siteContent.ts, checked against the code. "Get started" goes to sign-up, "Sign in" to sign-in.
 */
export default function WelcomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { wide, medium, width } = useSiteWidth();
  const scroller = useRef<ScrollViewInstance>(null);
  const ys = useRef<Record<string, number>>({});
  // section positions are measured inside the main landmark, so its own offset (the header's height) is added
  const go = (key: string) => scroller.current?.scrollTo({ y: Math.max(0, (ys.current.main ?? 0) + (ys.current[key] ?? 0) - 8), animated: !reduced });
  const mark = (key: string) => ({ onLayout: (e: { nativeEvent: { layout: { y: number } } }) => void (ys.current[key] = e.nativeEvent.layout.y) });
  const [screen, setScreen] = useState<PreviewKey>('trips');

  const links = [
    { label: 'Features', testID: 'nav-features', onPress: () => go('features') },
    { label: 'How it works', testID: 'nav-how', onPress: () => go('how') },
    { label: 'About', testID: 'nav-about', page: 'about' as const },
    { label: 'Help Center', testID: 'nav-help', page: 'help' as const },
  ];
  const pad = width < 400 ? spacing.md : spacing.lg;
  const column = (children: ReactNode) => <View style={{ width: '100%', maxWidth: SITE_MAX, alignSelf: 'center', paddingHorizontal: pad }}>{children}</View>;
  const inner = Math.min(width, SITE_MAX) - pad * 2 - 16; // 16: room for a classic scrollbar
  const section = wide ? spacing.xl * 3 : spacing.xl * 2;
  const h1 = wide ? 60 : medium ? 48 : width < 380 ? 32 : 36;
  const sideBySide = width >= 760;
  const phoneScale = sideBySide ? (wide ? 0.82 : 0.72) : Math.min(0.8, inner / PHONE_W);
  const featureCols = width >= 1100 ? 4 : medium ? 2 : 1;
  const current = PREVIEW_SCREENS.find((s) => s.key === screen) ?? PREVIEW_SCREENS[0];
  const Preview = PREVIEW[current.key];

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView ref={scroller} testID="landing" contentContainerStyle={{ paddingBottom: 0 }}>
        <SiteHeader links={links} />

        <View role="main" {...mark('main')}>
        {/* Hero */}
        <View testID="hero">
          {column(
            <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? spacing.xl * 1.5 : spacing.lg, paddingVertical: wide ? spacing.xl * 2 : spacing.xl }}>
              <View style={{ flex: wide ? 1 : undefined, gap: spacing.lg }}>
                <AppText variant="eyebrow" tone="accent">
                  Trip expenses, budgets and insights
                </AppText>
                <AppText variant="display" role="heading" aria-level={1} testID="hero-title" style={{ fontSize: h1, lineHeight: Math.round(h1 * 1.08), letterSpacing: -1 }}>
                  {'Travel together.\nKeep expenses simple.'}
                </AppText>
                <AppText tone="secondary" testID="hero-lead" style={{ fontSize: medium ? 19 : 17, lineHeight: medium ? 29 : 26, maxWidth: 560 }}>
                  Track travel expenses, split costs, manage budgets and understand your spending, all in one place, for a trip on your own or with a group.
                </AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
                  <CtaButton testID="hero-get-started" label="Get started" onPress={() => router.push('/sign-up')} primary />
                  <CtaButton testID="hero-how" label="See how it works" onPress={() => go('how')} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.xs }}>
                  <AppText tone="secondary">Already have an account?</AppText>
                  <Pressable testID="hero-login" role="link" aria-label="Sign in" onPress={() => router.push('/sign-in')} style={(st) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 4, borderRadius: radius.md, ...focusRing((st as { focused?: boolean }).focused, colors.primaryText) })}>
                    <AppText tone="brand" style={{ fontWeight: '700', textDecorationLine: 'underline' }}>
                      Sign in
                    </AppText>
                  </Pressable>
                </View>
              </View>
              <View style={{ flex: wide ? 1 : undefined }}>
                {wide ? (
                  <View style={{ height: 560 }}>
                    <View style={{ position: 'absolute', right: 0, top: 0, width: '82%' }}>
                      <TripPhoto scene="coast" slug="beach-4" seed="landing-hero" scrim={false} height={500} radiusAll={radius.xl} />
                    </View>
                    <View style={{ position: 'absolute', left: 0, bottom: 0 }}>
                      <ExpensesPreview scale={0.62} />
                    </View>
                  </View>
                ) : (
                  <TripPhoto scene="coast" slug="beach-4" seed="landing-hero" scrim={false} height={medium ? 300 : 190} radiusAll={radius.xl} />
                )}
              </View>
            </View>,
          )}
        </View>

        {/* Product previews: one screen at a time, chosen with the app's own underline tabs */}
        <View testID="previews" style={{ backgroundColor: colors.surface2, paddingVertical: section }}>
          {column(
            <>
              <SectionHeading eyebrow="Inside the app" title="See TripMate in action" lead="The app's screens, shown with sample trips and made-up names." />
              <View style={{ width: '100%', maxWidth: 760, alignSelf: 'center', marginBottom: spacing.lg }}>
                <PreviewTabs value={screen} onChange={setScreen} />
              </View>
              <View
                role="tabpanel"
                aria-label={current.label}
                testID="preview-panel"
                style={{ flexDirection: sideBySide ? 'row' : 'column', alignItems: 'center', justifyContent: 'center', gap: sideBySide ? spacing.xl * 2 : spacing.lg }}
              >
                <View testID={`preview-screen-${current.key}`}>
                  <Preview scale={phoneScale} />
                </View>
                <View style={{ flexShrink: 1, maxWidth: 440, gap: spacing.md, alignSelf: sideBySide ? 'center' : 'stretch' }}>
                  <AppText variant="heading" role="heading" aria-level={3} testID="preview-title" style={{ fontSize: medium ? 26 : 22, lineHeight: medium ? 32 : 28 }}>
                    {current.title}
                  </AppText>
                  <View style={{ gap: spacing.sm }} role="list">
                    {current.points.map((t) => (
                      <View key={t} role="listitem" style={{ flexDirection: 'row', gap: spacing.sm }}>
                        <View style={{ marginTop: 2 }} aria-hidden>
                          <Icon name="check" color={colors.primaryText} size={18} />
                        </View>
                        <AppText tone="secondary" style={{ flex: 1, fontSize: 17, lineHeight: 25 }}>
                          {t}
                        </AppText>
                      </View>
                    ))}
                  </View>
                </View>
              </View>
            </>,
          )}
        </View>

        {/* Features */}
        <View {...mark('features')} testID="features" style={{ paddingVertical: section }}>
          {column(
            <>
              <SectionHeading eyebrow="Features" title="Everything the money side of a trip needs" lead="Shared costs, private costs, budgets and settling up, without a spreadsheet." />
              <View style={{ gap: spacing.md }}>
                {rows(FEATURES, featureCols).map((row, r) => (
                  <View key={r} style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'stretch' }}>
                    {row.map((f) => (
                      <View key={f.title} testID="feature-card" style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, padding: spacing.lg - 4, gap: spacing.sm }}>
                        <View aria-hidden style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center', marginBottom: 2 }}>
                          <Icon name={f.icon as IconName} color={colors.primaryText} size={22} />
                        </View>
                        <AppText variant="heading" role="heading" aria-level={3}>
                          {f.title}
                        </AppText>
                        <AppText tone="secondary">{f.body}</AppText>
                      </View>
                    ))}
                    {row.length < featureCols && Array.from({ length: featureCols - row.length }, (_, i) => <View key={`pad-${i}`} style={{ flex: 1 }} />)}
                  </View>
                ))}
              </View>
            </>,
          )}
        </View>

        {/* How it works */}
        <View {...mark('how')} testID="how-it-works" style={{ paddingVertical: section, backgroundColor: colors.surface, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border }}>
          {column(
            <>
              <SectionHeading eyebrow="How it works" title="From the first cost to settled up" />
              <View role="list" style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? spacing.lg : spacing.md }}>
                {STEPS.map((s, i) => (
                  <View
                    key={s.title}
                    role="listitem"
                    testID="how-step"
                    style={{ flex: wide ? 1 : undefined, flexDirection: wide ? 'column' : 'row', gap: wide ? spacing.sm : spacing.md, borderTopWidth: wide ? 2 : 0, borderTopColor: colors.wood, paddingTop: wide ? spacing.md : 0 }}
                  >
                    <AppText aria-hidden style={{ fontFamily: fontFamily.display, fontSize: wide ? 36 : 28, lineHeight: wide ? 40 : 32, fontWeight: '600', color: colors.woodText, minWidth: wide ? undefined : 40 }}>{`0${i + 1}`}</AppText>
                    <View style={{ flex: wide ? undefined : 1, gap: spacing.xs }}>
                      <AppText variant="heading" role="heading" aria-level={3} style={{ fontSize: 19, lineHeight: 25 }}>
                        {s.title}
                      </AppText>
                      <AppText tone="secondary">{s.body}</AppText>
                    </View>
                  </View>
                ))}
              </View>
            </>,
          )}
        </View>

        {/* Plain statement about money */}
        <View testID="no-money" style={{ paddingVertical: wide ? spacing.xl * 2 : spacing.xl }}>
          {column(
            <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? spacing.xl * 2 : spacing.lg }}>
              <View style={{ flex: wide ? 1 : undefined, gap: spacing.sm }}>
                <AppText variant="display" role="heading" aria-level={2} style={{ fontSize: wide ? 34 : 28, lineHeight: wide ? 40 : 34 }}>
                  TripMate never touches your money
                </AppText>
                <AppText testID="no-money-notice" style={{ fontWeight: '600', fontSize: 17, lineHeight: 25 }}>
                  {NO_MONEY_NOTICE}
                </AppText>
              </View>
              <View style={{ flex: wide ? 1 : undefined, gap: spacing.sm, justifyContent: 'center' }} testID="not-doing" role="list">
                {NOT_DOING.map((t) => (
                  <View key={t} role="listitem" style={{ flexDirection: 'row', gap: spacing.sm }}>
                    <View aria-hidden style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.wood, marginTop: 9 }} />
                    <AppText tone="secondary" style={{ flex: 1 }}>
                      {t}
                    </AppText>
                  </View>
                ))}
              </View>
            </View>,
          )}
        </View>

        {/* Closing call to action */}
        <View style={{ paddingBottom: section }}>
          {column(
            <View testID="final-cta" style={{ flexDirection: wide ? 'row' : 'column', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.xl, overflow: 'hidden' }}>
              <View style={{ flex: wide ? 1 : undefined }}>
                <TripPhoto scene="hills" slug="mountain-3" seed="landing-cta" scrim={false} height={wide ? 320 : 170} />
              </View>
              <View style={{ flex: wide ? 1 : undefined, padding: wide ? spacing.xl * 1.5 : spacing.lg, gap: spacing.md, justifyContent: 'center', alignItems: 'flex-start' }}>
                <AppText variant="display" role="heading" aria-level={2} style={{ fontSize: wide ? 38 : 28, lineHeight: wide ? 44 : 34 }}>
                  Your next trip starts here.
                </AppText>
                <AppText tone="secondary" style={{ fontSize: 17, lineHeight: 25 }}>
                  Create a trip, add the people and log the first cost.
                </AppText>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginTop: spacing.xs }}>
                  <CtaButton testID="cta-signup" label="Get started" onPress={() => router.push('/sign-up')} primary />
                  <CtaButton testID="cta-login" label="Sign in" onPress={() => router.push('/sign-in')} />
                </View>
              </View>
            </View>,
          )}
        </View>

        </View>

        <SiteFooter onFeatures={() => go('features')} onHow={() => go('how')} />
      </ScrollView>
    </SafeAreaView>
  );
}

function CtaButton({ label, onPress, primary = false, testID }: { label: string; onPress: () => void; primary?: boolean; testID: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      role="link"
      aria-label={label}
      style={(st) => ({
        minHeight: 52,
        paddingHorizontal: spacing.lg,
        borderRadius: radius.md,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: primary ? colors.primary : 'transparent',
        borderWidth: primary ? 0 : 1.5,
        borderColor: colors.primaryText,
        opacity: st.pressed ? 0.85 : 1,
        ...focusRing((st as { focused?: boolean }).focused, primary ? colors.onPrimary : colors.primaryText),
      })}
    >
      <AppText style={{ fontWeight: '700', fontSize: 17, color: primary ? colors.onPrimary : colors.primaryText }}>{label}</AppText>
    </Pressable>
  );
}
