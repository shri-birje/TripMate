import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText } from '../../components/AppText';
import { Button } from '../../components/Button';
import { TripPhoto } from '../../components/TripPhoto';
import type { PhotoSlug } from '../../lib/photoCatalog';
import { pendingInvite } from '../../lib/pendingInvite';
import { ONBOARDING_SLIDES, markOnboardingSeen, readOnboardingSeen, shouldShowOnboarding } from '../../lib/onboarding';
import { sessionStorage } from '../../lib/sessionStorage';
import { duration, useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, spacing } from '../../theme/tokens';
import { useUserId } from '../auth/AuthProvider';

/**
 * Wraps the signed-in app: a new phone user sees three short, skippable screens once; everyone else passes straight through.
 * It asks for no permission, creates nothing, and steps aside for an invitation link.
 */
export function OnboardingGate({ children }: { children: ReactNode }) {
  const userId = useUserId();
  const [seen, setSeen] = useState<boolean | null>(null);
  useEffect(() => {
    if (!userId || Platform.OS === 'web') return;
    let alive = true;
    void readOnboardingSeen(sessionStorage, userId).then((v) => alive && setSeen(v));
    return () => {
      alive = false;
    };
  }, [userId]);
  const show = shouldShowOnboarding({ platform: Platform.OS === 'web' ? 'web' : 'native', signedIn: userId !== null, seen, waitingInvite: pendingInvite.peek() !== null });
  if (!show || !userId) return <>{children}</>;
  const finish = () => {
    setSeen(true);
    void markOnboardingSeen(sessionStorage, userId);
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
