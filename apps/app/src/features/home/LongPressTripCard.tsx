import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { canAddExpense, isTripAdmin, type Trip } from '@tripmate/core';
import { AppText } from '../../components/AppText';
import { useUserId } from '../auth/AuthProvider';
import { useTripDetails } from '../trips/tripDetailsApi';
import { MenuItem } from '../../components/AnchoredMenu';
import { hapticLongPress } from '../../lib/haptics';
import { useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { TripCard } from '../trips/TripCard';

const MENU_WIDTH = 224;
const MENU_HEIGHT = 112; // two 48 px rows plus padding
const LIFT = 1.04;
const BOTTOM_CLEARANCE = 96; // room kept for the bottom navigation bar and the screen edge

/** Touch devices only: the phone apps, and a browser on a phone or tablet. A desktop mouse never gets the long-press menu. */
export function longPressMenuAvailable(): boolean {
  if (Platform.OS !== 'web') return true;
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

const ACTIONS = [
  { name: 'edit', label: 'Edit trip' },
  { name: 'addExpense', label: 'Add expense' },
];

/**
 * A trip card on the phone's Home. Pressing and holding for about 0.4 s gives a short haptic tap, lifts the card (scale 1.04, a deeper shadow)
 * over a dimmed background and shows a small menu next to it: Edit and Add expense. Tapping outside, Back or the menu closes it and the card
 * settles back. A normal tap still opens the trip, and a scroll never starts it (the press is cancelled as soon as the finger moves to scroll).
 * Screen readers get the same two actions as custom actions on the card. Everywhere else it is just the TripCard.
 */
export function LongPressTripCard({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  const router = useRouter();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [lift, setLift] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const scale = useRef(new Animated.Value(1)).current;
  const fade = useRef(new Animated.Value(0)).current;
  const enabled = longPressMenuAvailable();
  const openedAt = useRef(0);

  const openMenu = useCallback(() => {
    hapticLongPress();
    openedAt.current = Date.now();
    ref.current?.measureInWindow((x, y, w, h) => setLift({ x, y, w, h }));
  }, []);

  useEffect(() => {
    if (!lift) return;
    if (reduced) {
      scale.setValue(LIFT);
      fade.setValue(1);
      return;
    }
    scale.setValue(1);
    fade.setValue(0);
    Animated.parallel([
      Animated.spring(scale, { toValue: LIFT, useNativeDriver: false, stiffness: 260, damping: 18 }),
      Animated.timing(fade, { toValue: 1, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: false }),
    ]).start();
  }, [lift, reduced, scale, fade]);

  const dismiss = useCallback(
    (then?: () => void) => {
      if (reduced) {
        setLift(null);
        then?.();
        return;
      }
      Animated.parallel([
        Animated.timing(scale, { toValue: 1, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: false }),
        Animated.timing(fade, { toValue: 0, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: false }),
      ]).start(() => {
        setLift(null);
        then?.();
      });
    },
    [reduced, scale, fade],
  );

  const run = useCallback(
    (name: string) => {
      if (name === 'edit') router.push(`/trips/${trip.id}/edit`);
      else if (name === 'addExpense') router.push(`/trips/${trip.id}/expenses/new`);
    },
    [router, trip.id],
  );

  if (!enabled) return <TripCard trip={trip} onPress={onOpen} />;

  // the menu goes below the card, or above it when there is no room underneath
  const below = lift ? lift.y + lift.h + 12 + MENU_HEIGHT < height - BOTTOM_CLEARANCE : true;
  const menuTop = lift ? lift.y + lift.h + 12 : 0;
  // The menu's right edge lines up with the right edge of the lifted card (the card grows about its centre), kept inside the screen.
  const cardRight = lift ? lift.x + lift.w / 2 + (lift.w * LIFT) / 2 : 0;
  const menuLeft = lift ? Math.min(Math.max(12, cardRight - MENU_WIDTH), width - MENU_WIDTH - 12) : 0;

  return (
    <>
      <View ref={ref} collapsable={false} style={{ opacity: lift ? 0 : 1 }}>
        <TripCard trip={trip} onPress={onOpen} longPress={{ onLongPress: openMenu, actions: ACTIONS, onAction: run }} />
      </View>
      {lift && (
        <Modal transparent visible animationType="none" onRequestClose={() => dismiss()} statusBarTranslucent>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)', opacity: fade }]} />
          <Pressable testID="trip-menu-backdrop" accessibilityLabel="Close menu" onPress={() => {
              // the finger lifting after the hold must not count as a tap outside
              if (Date.now() - openedAt.current > 350) dismiss();
            }}
            style={StyleSheet.absoluteFill}
          />
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: lift.x,
              top: lift.y,
              width: lift.w,
              transform: [{ scale }],
              borderRadius: radius.lg,
              shadowColor: '#000',
              shadowOpacity: 0.32,
              shadowRadius: 22,
              shadowOffset: { width: 0, height: 12 },
              elevation: 18,
            }}
          >
            <TripCard trip={trip} />
          </Animated.View>
          <Animated.View
            testID="trip-menu"
            role="menu"
            aria-label={`Actions for ${trip.name}`}
            style={{
              position: 'absolute',
              left: menuLeft,
              ...(below ? { top: menuTop } : { bottom: height - (lift.y - 12) }),
              width: MENU_WIDTH,
              paddingVertical: 4,
              backgroundColor: colors.surface,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.border,
              opacity: fade,
              transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [below ? -6 : 6, 0] }) }],
              shadowColor: '#000',
              shadowOpacity: 0.22,
              shadowRadius: 16,
              shadowOffset: { width: 0, height: 8 },
              elevation: 12,
            }}
          >
            <MenuRows tripId={trip.id} onPick={(name) => dismiss(() => run(name))} />
          </Animated.View>
        </Modal>
      )}
    </>
  );
}

/**
 * The menu's rows, limited to what this person may do. Edit is for trip administrators only; Add expense is for people on the trip while it is
 * not archived (the same rules as the trip screen, from isTripAdmin and canAddExpense). The details load in the background when the menu opens: until
 * they are known both rows show (the screens and the database still refuse what is not allowed), once known the others are hidden.
 */
function MenuRows({ tripId, onPick }: { tripId: string; onPick: (name: string) => void }) {
  const { colors } = useTheme();
  const userId = useUserId();
  const { data } = useTripDetails(tripId);
  const showEdit = !data || (isTripAdmin(data, userId) && data.trip.status !== 'archived');
  const showAdd = !data || canAddExpense(data, userId).canAdd;
  return (
    <>
      {showEdit && <MenuItem testID="trip-menu-edit" icon="edit" label="Edit" onPress={() => onPick('edit')} />}
      {showAdd && <MenuItem testID="trip-menu-add-expense" icon="plus" label="Add Expense" onPress={() => onPick('addExpense')} />}
      {!showEdit && !showAdd && (
        <AppText testID="trip-menu-none" variant="small" style={{ color: colors.textSecondaryOnSurface, padding: 12 }}>
          Nothing to change on this trip.
        </AppText>
      )}
    </>
  );
}
