import { Animated, View } from 'react-native';
import { REFRESH_HOLD } from '../lib/elastic';
import { useTheme } from '../theme/ThemeProvider';

/**
 * The pull-to-refresh spinner. It sits in the gap that opens above the page as the page is pulled down and rides with the pull (so there is no empty space
 * when nothing is happening). While pulling it turns with the finger and, once the threshold is reached, the ring fills and pops slightly; while
 * refreshing it spins until the real refresh ends. A solid disc with a border keeps it visible on both themes; it is never drawn without its ring.
 */
export function PullSpinner({ pull, armed, spin }: { pull: Animated.Value; armed: Animated.Value; spin: Animated.Value }) {
  const { colors } = useTheme();
  const SIZE = 38;
  const turn = Animated.add(pull.interpolate({ inputRange: [0, 200], outputRange: [0, 520] }), spin.interpolate({ inputRange: [0, 1], outputRange: [0, 360] })).interpolate({
    inputRange: [0, 360],
    outputRange: ['0deg', '360deg'],
  });
  return (
    <Animated.View
      pointerEvents="none"
      testID="pull-spinner"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        alignItems: 'center',
        zIndex: 5,
        opacity: pull.interpolate({ inputRange: [6, 30], outputRange: [0, 1], extrapolate: 'clamp' }),
        // the disc travels at 0.8 of the pull and ends centred in the gap that is held open while refreshing
        transform: [{ translateY: pull.interpolate({ inputRange: [0, REFRESH_HOLD, 400], outputRange: [-SIZE, (REFRESH_HOLD - SIZE) / 2, 330] }) }],
      }}
    >
      <Animated.View
        style={{
          width: SIZE,
          height: SIZE,
          borderRadius: SIZE / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: colors.border,
          elevation: 3,
          shadowColor: '#000',
          shadowOpacity: 0.18,
          shadowRadius: 5,
          shadowOffset: { width: 0, height: 2 },
          transform: [{ scale: armed.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }) }],
        }}
      >
        <Animated.View style={{ width: 22, height: 22, transform: [{ rotate: turn }] }}>
          {/* the track and the moving arc */}
          <View style={{ position: 'absolute', width: 22, height: 22, borderRadius: 11, borderWidth: 3, borderColor: colors.border }} />
          <View style={{ position: 'absolute', width: 22, height: 22, borderRadius: 11, borderWidth: 3, borderColor: 'transparent', borderTopColor: colors.primaryText, borderRightColor: colors.primaryText }} />
        </Animated.View>
        {/* the full ring that appears when letting go would refresh */}
        <Animated.View style={{ position: 'absolute', width: SIZE - 8, height: SIZE - 8, borderRadius: (SIZE - 8) / 2, borderWidth: 2, borderColor: colors.primaryText, opacity: armed }} />
      </Animated.View>
    </Animated.View>
  );
}
