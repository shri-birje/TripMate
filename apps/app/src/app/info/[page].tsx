import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { SiteFooter, SiteTopBar } from '../../features/site/SiteParts';
import { INFO_PAGES, PLACEHOLDER_NOTICE, isInfoPage } from '../../features/site/siteContent';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';

/**
 * The ONE implementation of the public information pages (About, Contact, Help Center, Privacy Policy, Terms, Photo credits). It is a plain document:
 * brand header, a readable column (about 70 characters wide), headed sections. It follows the saved or device appearance automatically (no switch here).
 * The legal pages are DRAFTS written from the real data flows; each says so, and every detail the operator must supply is a visible [TO BE SUPPLIED]
 * marker, never an invented fact. Open to everyone, signed in or not. The app opens this page outside itself (new tab / device browser, see lib/publicSite.ts).
 */
export default function InfoScreen() {
  const params = useLocalSearchParams<{ page?: string | string[] }>();
  const raw = (Array.isArray(params.page) ? params.page[0] : params.page) ?? '';
  const { colors } = useTheme();
  const router = useRouter();
  // The Contact page is an unlinked draft (no real contact details exist yet): a direct visit goes to About.
  if (raw === 'contact') return <Redirect href="/info/about" />;
  const page = isInfoPage(raw) ? INFO_PAGES[raw] : null;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
        <SiteTopBar showTheme={false} maxWidth={720 + spacing.lg * 2} />
        <View style={{ flexGrow: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl * 2 }}>
          <View testID="info-column" role="main" style={{ width: '100%', maxWidth: 720, alignSelf: 'center', gap: spacing.lg }}>
            <View style={{ gap: spacing.sm }}>
              <AppText variant="title" testID="info-title" role="heading" aria-level={1}>
                {page ? page.title : 'Page not found'}
              </AppText>
              {page?.intro && (
                <AppText tone="secondary" style={{ fontSize: 17, lineHeight: 26 }}>
                  {page.intro}
                </AppText>
              )}
            </View>
            {page?.draft && (
              <View style={{ borderLeftWidth: 4, borderLeftColor: colors.wood, backgroundColor: colors.surface2, borderRadius: radius.md, padding: spacing.md, gap: 4 }}>
                <AppText variant="eyebrow" tone="accent">
                  Draft
                </AppText>
                <AppText testID="info-placeholder">{PLACEHOLDER_NOTICE}</AppText>
              </View>
            )}
            {page?.sections.map((s) => (
              <View key={s.heading} style={{ gap: spacing.sm, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border }} testID={`info-section-${s.heading.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>
                <AppText variant="heading" role="heading" aria-level={2}>
                  {s.heading}
                </AppText>
                {s.body.map((p) => (
                  <AppText key={p} tone="secondary" style={{ lineHeight: 25 }}>
                    {p}
                  </AppText>
                ))}
              </View>
            ))}
            {!page && <AppText tone="secondary">That page does not exist.</AppText>}
          </View>
        </View>
        <SiteFooter onFeatures={() => router.push('/welcome')} onHow={() => router.push('/welcome')} />
      </ScrollView>
    </SafeAreaView>
  );
}
