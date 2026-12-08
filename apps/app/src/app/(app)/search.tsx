import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Keyboard, Pressable, TextInput, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { TripCard } from '../../features/trips/TripCard';
import { useTrips } from '../../features/trips/tripApi';
import { searchTripsByName } from '../../features/trips/tripSearch';
import { Icon } from '../../components/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { spacing } from '../../theme/tokens';

/**
 * Search: finds your trips by NAME among the trips already loaded on this device. (Searching by destination,
 * traveller, dates or expenses is not supported, so it is not offered.) A result opens the usual trip page.
 */
export default function SearchScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // Opening Search (from the Home bar or the desktop rail) puts the cursor in the box and opens the keyboard, every time the screen is shown.
  useFocusEffect(
    useCallback(() => {
      const t = setTimeout(() => inputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }, []),
  );
  const { data: trips, isPending, error, refetch, isFetching } = useTrips();
  const [query, setQuery] = useState('');
  const results = useMemo(() => (trips ? searchTripsByName(trips, query) : []), [trips, query]);
  const typed = query.trim().length > 0;

  return (
    <Screen>
      <View style={{ marginTop: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <Pressable
          testID="search-back"
          onPress={() => router.navigate('/')}
          role="button"
          aria-label="Back to Home"
          style={({ pressed }) => ({ width: 44, height: 44, marginLeft: -10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
        >
          <Icon name="back" color={colors.textPrimary} size={28} />
        </Pressable>
        <AppText variant="title" role="heading" aria-level={1}>
          Search
        </AppText>
      </View>

      <TextField
        testID="search-input"
        inputRef={inputRef}
        autoFocus
        label="Trip name"
        value={query}
        onChangeText={setQuery}
        placeholder="Search your trips by name"
        autoCapitalize="none"
        returnKeyType="search"
        onSubmitEditing={() => Keyboard.dismiss()}
        trailing={
          typed ? (
            <Pressable
              testID="search-clear"
              onPress={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              role="button"
              aria-label="Clear search"
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Icon name="close" color={colors.textSecondaryOnSurface} size={20} />
            </Pressable>
          ) : null
        }
      />

      {isPending && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }} testID="search-loading" aria-busy>
          <ActivityIndicator color={colors.primaryText} />
          <AppText tone="secondary">Loading your trips…</AppText>
        </View>
      )}

      {error && !trips && (
        <Card>
          <Banner kind="error" testID="search-error">
            {error.message}
          </Banner>
          <Button label="Try again" variant="secondary" onPress={() => void refetch()} loading={isFetching} />
        </Card>
      )}

      {trips && !typed && (
        <AppText tone="secondary" testID="search-hint">
          Type part of a trip name to find it.
        </AppText>
      )}

      {trips && typed && results.length === 0 && (
        <Card>
          <AppText variant="heading" testID="search-empty">
            No trips match “{query.trim()}”
          </AppText>
          <AppText tone="secondary">Check the spelling, or try a shorter part of the name.</AppText>
        </Card>
      )}

      {results.length > 0 && (
        <View style={{ gap: spacing.md }} testID="search-results">
          <AppText variant="eyebrow" tone="secondary">
            {results.length === 1 ? '1 trip' : `${results.length} trips`}
          </AppText>
          {results.map((t) => (
            <TripCard key={t.id} trip={t} onPress={() => router.push(`/trips/${t.id}`)} />
          ))}
        </View>
      )}
    </Screen>
  );
}
