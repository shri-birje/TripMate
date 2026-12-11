import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, BackHandler, Keyboard, Platform, Pressable, TextInput, View, type ViewStyle } from 'react-native';
import { AnchoredMenu, MenuItem } from '../../components/AnchoredMenu';
import { Brand } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import { useInfoLink } from '../../lib/publicSite';
import { useReducedMotion } from '../../theme/motion';
import { useTheme } from '../../theme/ThemeProvider';
import { fontFamily } from '../../theme/fonts';
import { fontSize, spacing } from '../../theme/tokens';

const BUTTON = 44;
const HEIGHT = 56;

/**
 * The compact PHONE header of Home: a search button on the left, the TripMate brand in the middle, a three-dot menu on the right.
 *
 * Tapping the search button grows it to the right into a full search field (a spring, not a fixed-time slide) while the brand and the menu fade
 * out, focuses the field so the keyboard opens, and shows a soft brand-coloured glow. The X at the right end clears the text, closes the
 * keyboard and folds the field back into the button; the brand and the menu return. Android's Back button does the same.
 * With reduced motion everything switches instantly. The website keeps its normal, always-visible search bar instead (see app/(app)/index.tsx).
 */
export function HomeHeader({ expanded, onExpandedChange, query, onQueryChange }: { expanded: boolean; onExpandedChange: (open: boolean) => void; query: string; onQueryChange: (q: string) => void }) {
  const { colors } = useTheme();
  const router = useRouter();
  const reduced = useReducedMotion();
  const openHelp = useInfoLink()('help');
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const menuAnchor = useRef<ComponentRef<typeof View>>(null);
  const progress = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  const [width, setWidth] = useState(0);
  const [focused, setFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const animateTo = useCallback(
    (to: 0 | 1) => {
      if (reduced) {
        progress.setValue(to);
        return;
      }
      Animated.spring(progress, { toValue: to, useNativeDriver: false, stiffness: 190, damping: 20, mass: 0.9 }).start();
    },
    [progress, reduced],
  );

  const open = useCallback(() => {
    onExpandedChange(true);
    animateTo(1);
    // focus inside the same tap so the keyboard opens with it
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [animateTo, onExpandedChange]);

  const close = useCallback(() => {
    onQueryChange('');
    Keyboard.dismiss();
    inputRef.current?.blur();
    onExpandedChange(false);
    animateTo(0);
  }, [animateTo, onExpandedChange, onQueryChange]);

  // Android Back folds the open search instead of leaving Home.
  useEffect(() => {
    if (!expanded || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [expanded, close]);

  const full = Math.max(BUTTON, width);
  const searchWidth = progress.interpolate({ inputRange: [0, 1], outputRange: [BUTTON, full], extrapolate: 'clamp' });
  const restOpacity = progress.interpolate({ inputRange: [0, 0.4], outputRange: [1, 0], extrapolate: 'clamp' });
  const fieldOpacity = progress.interpolate({ inputRange: [0.45, 0.9], outputRange: [0, 1], extrapolate: 'clamp' });

  const glow: ViewStyle = focused
    ? Platform.OS === 'web'
      ? ({ boxShadow: `0 0 0 4px ${colors.primary}33` } as ViewStyle)
      : { shadowColor: colors.primary, shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 0 }, elevation: 4 }
    : {};

  return (
    <View testID="home-header" style={{ height: HEIGHT, justifyContent: 'center' }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {/* the brand and the menu: fade away while the search is open */}
      <Animated.View pointerEvents={expanded ? 'none' : 'auto'} style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', opacity: restOpacity }}>
        <View style={{ width: BUTTON }} />
        <View testID="home-brand">
          <Brand />
        </View>
        <View ref={menuAnchor} collapsable={false}>
          <Pressable
            testID="home-menu"
            role="button"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onPress={() => setMenuOpen(true)}
            hitSlop={4}
            style={({ pressed }) => ({ width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.surface2 : 'transparent' })}
          >
            <Icon name="dots" color={colors.textPrimary} size={26} />
          </Pressable>
        </View>
      </Animated.View>

      {/* the search: a round button that grows into the field */}
      <Animated.View
        style={[
          {
            position: 'absolute',
            left: 0,
            top: (HEIGHT - BUTTON) / 2,
            height: BUTTON,
            width: searchWidth,
            borderRadius: BUTTON / 2,
            backgroundColor: colors.surface,
            borderWidth: focused ? 2 : 1,
            borderColor: focused ? colors.primaryText : colors.border,
            flexDirection: 'row',
            alignItems: 'center',
            overflow: 'hidden',
          },
          glow,
        ]}
      >
        <Pressable
          testID="home-search-open"
          role="button"
          aria-label={expanded ? 'Search your trips' : 'Open search'}
          aria-expanded={expanded}
          onPress={expanded ? () => inputRef.current?.focus() : open}
          style={{ width: BUTTON - 2, height: BUTTON, alignItems: 'center', justifyContent: 'center' }}
        >
          <Icon name="search" color={colors.textPrimary} size={22} />
        </Pressable>
        <Animated.View style={{ flex: 1, opacity: fieldOpacity }} pointerEvents={expanded ? 'auto' : 'none'}>
          <TextInput
            ref={inputRef}
            testID="home-search-input"
            value={query}
            onChangeText={onQueryChange}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="Search trips"
            placeholderTextColor={colors.textSecondaryOnSurface}
            aria-label="Search your trips"
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            onSubmitEditing={() => Keyboard.dismiss()}
            style={{ height: BUTTON, paddingHorizontal: spacing.xs, color: colors.textPrimary, fontFamily: fontFamily.body, fontSize: fontSize.body, outlineStyle: 'none' } as never}
          />
        </Animated.View>
        <Animated.View style={{ opacity: fieldOpacity }} pointerEvents={expanded ? 'auto' : 'none'}>
          <Pressable testID="home-search-close" role="button" aria-label="Clear search and close" onPress={close} hitSlop={4} style={{ width: BUTTON, height: BUTTON, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="close" color={colors.textPrimary} size={22} />
          </Pressable>
        </Animated.View>
      </Animated.View>

      <AnchoredMenu visible={menuOpen} anchorRef={menuAnchor} onClose={() => setMenuOpen(false)} testID="home-menu-popover" label="More options">
        {Platform.OS !== 'web' && (
          <MenuItem
            testID="home-menu-settings"
            icon="settings"
            label="Settings"
            onPress={() => {
              setMenuOpen(false);
              router.navigate('/settings');
            }}
          />
        )}
        <MenuItem
          testID="home-menu-help"
          icon="help"
          label="Help & feedback"
          onPress={() => {
            setMenuOpen(false);
            openHelp.onPress();
          }}
        />
      </AnchoredMenu>
    </View>
  );
}
