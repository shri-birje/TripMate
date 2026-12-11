import { Image, View } from 'react-native';
import type { PreviewKey } from './siteContent';
import { useTheme } from '../../theme/ThemeProvider';

/**
 * The website's product previews are SCREENSHOTS of the running app (apps/app/assets/landing), taken with synthetic data: made-up people and
 * trips, one credited scenery photograph as the sample cover. They are regenerated with `scripts/ui-check.ts` (scenario Z, SHOT_JPEG=1 and
 * LANDING_SHOTS, see docs/SCREENSHOTS.md), so they cannot drift from the real screens the way a hand-drawn copy would. Nothing inside a
 * preview can be focused or pressed; it is announced as one image with a description.
 */

const SCREEN_W = 390;
const SCREEN_H = 844;
const BEZEL = 12;
export const PHONE_W = SCREEN_W + BEZEL * 2;
export const PHONE_H = SCREEN_H + BEZEL * 2;

/* Metro needs literal require() paths, so every picture is listed. */
const SHOTS: Record<'light' | 'dark', Record<PreviewKey, number>> = {
  light: {
    trips: require('../../../assets/landing/trips-light.jpg'),
    trip: require('../../../assets/landing/trip-light.jpg'),
    plan: require('../../../assets/landing/plan-light.jpg'),
    expenses: require('../../../assets/landing/expenses-light.jpg'),
    balances: require('../../../assets/landing/balances-light.jpg'),
    repayments: require('../../../assets/landing/repayments-light.jpg'),
    insights: require('../../../assets/landing/insights-light.jpg'),
    budget: require('../../../assets/landing/budget-light.jpg'),
  },
  dark: {
    trips: require('../../../assets/landing/trips-dark.jpg'),
    trip: require('../../../assets/landing/trip-dark.jpg'),
    plan: require('../../../assets/landing/plan-dark.jpg'),
    expenses: require('../../../assets/landing/expenses-dark.jpg'),
    balances: require('../../../assets/landing/balances-dark.jpg'),
    repayments: require('../../../assets/landing/repayments-dark.jpg'),
    insights: require('../../../assets/landing/insights-dark.jpg'),
    budget: require('../../../assets/landing/budget-dark.jpg'),
  },
};

const LABELS: Record<PreviewKey, string> = {
  trips: 'The Home screen listing sample trips with cover photos',
  trip: 'A sample trip with its cover photo and the Overview, Members, Plan and About tabs',
  plan: 'The Plan tab with itinerary, packing list, tasks and polls',
  expenses: 'Sample expenses grouped by day',
  balances: 'Sample balances showing who owes whom',
  repayments: 'Sample repayments and their confirmation status',
  insights: 'Sample spending insights by category',
  budget: 'Sample trip and personal budgets',
};

/** A phone (dark bezel, rounded corners, speaker notch) around a screenshot of the app, scaled as one piece. `offsetY` slides the picture up (in screen px) to show a lower part of it. */
export function ScreenshotPreview({ shot, scale, offsetY = 0 }: { shot: PreviewKey; scale: number; offsetY?: number }) {
  const { colors, scheme } = useTheme();
  const bezel = scheme === 'dark' ? colors.surface2 : colors.textPrimary;
  const edge = scheme === 'dark' ? colors.textSecondary : colors.textPrimary;
  return (
    <View aria-label={LABELS[shot]} role="img" testID="phone-frame" style={{ width: PHONE_W * scale, height: PHONE_H * scale }}>
      <View
        pointerEvents="none"
        aria-hidden
        style={{ width: PHONE_W, height: PHONE_H, transform: [{ scale }], transformOrigin: 'top left', backgroundColor: bezel, borderRadius: 52, borderWidth: 1.5, borderColor: edge, padding: BEZEL - 1.5 }}
      >
        <View style={{ width: SCREEN_W, height: SCREEN_H, borderRadius: 40, overflow: 'hidden', backgroundColor: colors.background }}>
          <Image source={SHOTS[scheme][shot]} accessible={false} resizeMode="cover" style={{ width: SCREEN_W, height: SCREEN_H, marginTop: -offsetY }} testID={`preview-image-${shot}`} />
          <View style={{ position: 'absolute', top: 10, alignSelf: 'center', width: 92, height: 24, borderRadius: 12, backgroundColor: bezel }} />
        </View>
      </View>
    </View>
  );
}
