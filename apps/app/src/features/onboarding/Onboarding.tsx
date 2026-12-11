import { usePathname } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Animated, BackHandler, ScrollView, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { Brand } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import { TripPhoto } from '../../components/TripPhoto';
import { PHONE_W, ScreenshotPreview } from '../site/PhonePreviews';
import { pendingInvite } from '../../lib/pendingInvite';
import { ONBOARDING_SLIDES, isInviteRoute, pageAt, shouldShowOnboarding, type OnboardingSlide } from '../../lib/onboarding';
import { useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useCompleteOnboarding, useProfile } from '../profile/profileApi';

/**
 * Wraps the signed-in app: a person whose ACCOUNT has not yet completed the introduction (profiles.onboarding_completed_at is NULL: a brand-new
 * email account on its first verified session, or a first-time Google account) sees four short, swipeable, skippable screens once, on the web and on the phone.
 * Finishing OR skipping calls complete_onboarding(), so it never shows again on any device or after a reinstall. There is no time rule.
 * It steps aside for an invitation or claim link (and then stays away for the rest of that session, so it never pops up over the trip they joined),
 * never shows during a password-recovery session (that is not signed in), and does not touch the legal gate (LegalGuard wraps this).
 * If the profile cannot be read, or the database has not had the update yet, it is simply not shown.
 */
export function OnboardingGate({ children }: { children: ReactNode }) {
  const userId = useUserId();
  const pathname = usePathname();
  const profile = useProfile();
  const complete = useCompleteOnboarding();
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const deferredFor = useRef<string | null>(null);
  const waitingInvite = pendingInvite.peek() !== null;
  const onInviteRoute = isInviteRoute(pathname);
  if (userId && (waitingInvite || onInviteRoute)) deferredFor.current = userId; // an invitation came first: no introduction this session
  const show = shouldShowOnboarding({
    signedIn: userId !== null,
    pending: profile.data ? profile.data.onboardingPending : null,
    waitingInvite,
    onInviteRoute,
    dismissed: userId !== null && (dismissedFor === userId || deferredFor.current === userId),
  });
  if (!show || !userId) return <>{children}</>;
  const finish = () => {
    setDismissedFor(userId); // gone at once, whatever the network does
    void complete();
  };
  return <OnboardingScreens onDone={finish} />;
}

/** Wider than this, the screens lay out side by side (picture left, words right); narrower, the picture sits above the words. */
const WIDE = 760;

function OnboardingScreens({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { width: winW, height: winH } = useWindowDimensions();
  const count = ONBOARDING_SLIDES.length;
  const [i, setI] = useState(0);
  const pager = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollX = useRef(new Animated.Value(0)).current;
  const [boxW, setBoxW] = useState(Math.min(winW, 980));
  // while Next/Back animates, scroll events from the animation must not flip the page number back and forth
  const target = useRef<number | null>(null);
  const wide = boxW >= WIDE;
  const last = i === count - 1;

  const goTo = useCallback(
    (n: number) => {
      const to = Math.max(0, Math.min(count - 1, n));
      target.current = reduced ? null : to;
      pager.current?.scrollTo({ x: to * boxW, animated: !reduced });
      setI(to);
    },
    [boxW, count, reduced],
  );

  // Android Back steps to the previous screen; on the first screen it does what it always did.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (i === 0) return false;
      goTo(i - 1);
      return true;
    });
    return () => sub.remove();
  }, [i, goTo]);

  // keep the page in place when the window is resized or rotated
  useEffect(() => {
    pager.current?.scrollTo({ x: i * boxW, animated: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background, alignItems: 'center' }} testID="onboarding">
      <View style={{ width: '100%', maxWidth: 980, flex: 1 }} onLayout={(e) => setBoxW(Math.round(e.nativeEvent.layout.width))}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: spacing.sm, minHeight: 52 }}>
          <Brand />
          {!last && <Button testID="onboarding-skip" label="Skip" variant="ghost" size="sm" onPress={onDone} />}
        </View>

        <ScrollView
          ref={pager}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          bounces={false}
          overScrollMode="never"
          scrollEventThrottle={16}
          onScrollBeginDrag={() => {
            target.current = null; // the person took over
          }}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
            useNativeDriver: false,
            listener: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
              const n = pageAt(e.nativeEvent.contentOffset.x, boxW, count);
              if (target.current !== null) {
                if (n === target.current && Math.abs(e.nativeEvent.contentOffset.x - target.current * boxW) < 2) target.current = null;
                return;
              }
              setI((cur) => (cur === n ? cur : n)); // renders only when the page changes, not per frame
            },
          })}
          style={{ flex: 1 }}
        >
          {ONBOARDING_SLIDES.map((slide, n) => (
            <Page key={slide.key} slide={slide} active={n === i} width={boxW} height={winH} wide={wide} />
          ))}
        </ScrollView>

        <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, paddingTop: spacing.sm, gap: spacing.md }}>
          <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }} role="progressbar" aria-label={`Step ${i + 1} of ${count}`}>
            {ONBOARDING_SLIDES.map((s, n) => {
              const range = [(n - 1) * boxW, n * boxW, (n + 1) * boxW];
              return (
                <Animated.View
                  key={s.key}
                  style={{
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: colors.primary,
                    width: scrollX.interpolate({ inputRange: range, outputRange: [8, 26, 8], extrapolate: 'clamp' }),
                    opacity: scrollX.interpolate({ inputRange: range, outputRange: [0.28, 1, 0.28], extrapolate: 'clamp' }),
                  }}
                />
              );
            })}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            {i > 0 && (
              <View style={{ flex: wide ? 0 : 1, minWidth: wide ? 120 : undefined }}>
                <Button testID="onboarding-back" label="Back" variant="secondary" onPress={() => goTo(i - 1)} />
              </View>
            )}
            <View style={{ flex: i > 0 && !wide ? 2 : 1, ...(wide ? { maxWidth: 320, marginLeft: 'auto' } : null) }}>
              <Button testID="onboarding-next" label={last ? 'Get started' : 'Next'} onPress={() => (last ? onDone() : goTo(i + 1))} />
            </View>
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}

/** One screen: the picture (scenery with a phone showing the real app) and the words. Scrolls vertically on a small phone so nothing is ever cut off. */
function Page({ slide, active, width, height, wide }: { slide: OnboardingSlide; active: boolean; width: number; height: number; wide: boolean }) {
  const { colors } = useTheme();
  const pad = spacing.lg;
  const picW = wide ? Math.min(440, width * 0.46) : width - pad * 2;
  const small = height < 700;
  const picH = wide ? Math.min(520, height - 260) : Math.max(180, Math.min(360, height * (small ? 0.3 : 0.36)));
  return (
    <ScrollView style={{ width }} contentContainerStyle={{ flexGrow: 1, padding: pad, paddingTop: spacing.sm, gap: spacing.lg, flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', justifyContent: 'center' }} showsVerticalScrollIndicator={false} nestedScrollEnabled>
      <View style={{ width: picW, alignSelf: 'center', borderRadius: radius.xl, overflow: 'hidden' }}>
        <TripPhoto scene={slide.scene} slug={slide.photo} seed={slide.key} scrim={slide.preview === null} height={picH}>
          {slide.preview ? (
            <View style={{ position: 'absolute', top: 22, left: 0, right: 0, alignItems: 'center' }}>
              <ScreenshotPreview shot={slide.preview} scale={Math.min(0.78, (picW - 48) / PHONE_W)} offsetY={slide.preview === 'plan' && !wide ? 250 : 0} />
            </View>
          ) : (
            <View style={{ position: 'absolute', left: spacing.md, right: spacing.md, bottom: spacing.md, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {slide.cues.map((c) => (
                <View key={c.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, minHeight: 34, borderRadius: 17, backgroundColor: 'rgba(14,22,18,0.62)' }}>
                  <Icon name={c.icon} color="#FFFFFF" size={16} />
                  <AppText variant="small" style={{ color: '#FFFFFF', fontWeight: '600' }}>{c.label}</AppText>
                </View>
              ))}
            </View>
          )}
        </TripPhoto>
      </View>
      <View style={{ flex: wide ? 1 : undefined, gap: spacing.sm + 2, maxWidth: wide ? 420 : undefined }}>
        <AppText variant="title" role="heading" aria-level={1} testID={active ? 'onboarding-title' : undefined} style={{ fontSize: small ? 25 : 28, lineHeight: small ? 31 : 34 }}>
          {slide.title}
        </AppText>
        <AppText tone="secondary" style={{ fontSize: 17, lineHeight: 25 }}>
          {slide.body}
        </AppText>
        {slide.preview && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs }}>
            {slide.cues.map((c) => (
              <View key={c.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, minHeight: 34, borderRadius: 17, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
                <Icon name={c.icon} color={colors.primaryText} size={16} />
                <AppText variant="small" style={{ fontWeight: '600' }}>{c.label}</AppText>
              </View>
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}
