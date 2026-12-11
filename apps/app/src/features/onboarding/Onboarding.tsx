import { usePathname } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { TripPhoto } from '../../components/TripPhoto';
import type { PhotoSlug } from '../../lib/photoCatalog';
import { pendingInvite } from '../../lib/pendingInvite';
import { ONBOARDING_SLIDES, isInviteRoute, shouldShowOnboarding } from '../../lib/onboarding';
import { duration, useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';
import { useCompleteOnboarding, useProfile } from '../profile/profileApi';

/**
 * Wraps the signed-in app: a person whose ACCOUNT has not yet completed the introduction (profiles.onboarding_completed_at is NULL: a brand-new
 * email account on its first verified session, or a first-time Google account) sees three short, skippable screens once, on the web and on the phone.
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

const SLIDE_PHOTO: Record<string, PhotoSlug> = { 'your-way': 'mountain-1', 'spend-smarter': 'beach-1', understand: 'lake-1' };

function OnboardingScreens({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [i, setI] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;
  const slide = ONBOARDING_SLIDES[i]!;
  const last = i === ONBOARDING_SLIDES.length - 1;

  useEffect(() => {
    if (reduced) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: duration('screen', false), easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [i, reduced, fade]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} testID="onboarding">
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', padding: spacing.md }}>
        <Button testID="onboarding-skip" label="Skip" variant="secondary" onPress={onDone} />
      </View>
      <Animated.View style={{ flex: 1, opacity: fade, padding: spacing.lg, gap: spacing.lg, justifyContent: 'center' }}>
        <View style={{ borderRadius: radius.xl, overflow: 'hidden' }}>
          <TripPhoto scene={slide.scene} slug={SLIDE_PHOTO[slide.key]} seed={slide.key} scrim={false} height={300} />
        </View>
        <View style={{ gap: spacing.sm }}>
          <AppText variant="title" role="heading" aria-level={1} testID="onboarding-title">
            {slide.title}
          </AppText>
          <AppText tone="secondary" style={{ fontSize: 18, lineHeight: 26 }}>
            {slide.body}
          </AppText>
        </View>
      </Animated.View>
      <View style={{ padding: spacing.lg, gap: spacing.md }}>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.sm }} aria-label={`Step ${i + 1} of ${ONBOARDING_SLIDES.length}`}>
          {ONBOARDING_SLIDES.map((s, n) => (
            <View key={s.key} style={{ width: n === i ? 24 : 8, height: 8, borderRadius: 4, backgroundColor: n === i ? colors.primary : colors.surface2 }} />
          ))}
        </View>
        <Button testID="onboarding-next" label={last ? 'Get started' : 'Next'} onPress={() => (last ? onDone() : setI(i + 1))} />
      </View>
    </SafeAreaView>
  );
}
