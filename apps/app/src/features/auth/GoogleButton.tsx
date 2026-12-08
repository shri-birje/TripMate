import { createElement, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { Banner } from '../../components/Banner';
import { fontFamily } from '../../theme/fonts';
import { fontSize, radius, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { useAuth } from './AuthProvider';

/** The official Google "G" mark. The four brand colours are the one place colours are not theme tokens (Google's brand rules). */
function GoogleMark({ size = 20 }: { size?: number }) {
  if (Platform.OS === 'web') {
    return createElement(
      'svg',
      { width: size, height: size, viewBox: '0 0 48 48', 'aria-hidden': true, focusable: false, style: { display: 'block', flexShrink: 0 } },
      createElement('path', { fill: '#EA4335', d: 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z' }),
      createElement('path', { fill: '#4285F4', d: 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z' }),
      createElement('path', { fill: '#FBBC05', d: 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z' }),
      createElement('path', { fill: '#34A853', d: 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z' }),
    );
  }
  // Phones have no SVG dependency here: a four-colour "G" letter stands in for the mark.
  return (
    <Text aria-hidden style={{ width: size, textAlign: 'center', fontSize: size, lineHeight: size + 2, fontWeight: '700', color: '#4285F4' }}>
      G
    </Text>
  );
}

/** "Continue with Google": neutral surface button with the G mark, then an "or" separator. Shown ABOVE the email form on sign-in and sign-up. */
export function GoogleButton({ note }: { note?: string }) {
  const { signInWithGoogle } = useAuth();
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await signInWithGoogle();
    if (!r.ok) setError(r.message);
    // 'redirecting' leaves the page; 'signed_in' is picked up by the route guard; 'cancelled' just re-enables the button
    if (!r.ok || r.outcome === 'cancelled') setBusy(false);
  }
  return (
    <View style={{ gap: spacing.md }}>
      {error && (
        <Banner kind="error" testID="google-error">
          {error}
        </Banner>
      )}
      <Pressable
        testID="google-continue"
        onPress={busy ? undefined : go}
        disabled={busy}
        role="button"
        aria-label="Continue with Google"
        aria-busy={busy}
        aria-disabled={busy}
        style={(state) => {
          const hovered = (state as { hovered?: boolean }).hovered === true;
          return {
            minHeight: 48,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: hovered || state.pressed ? colors.surface2 : colors.surface,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: spacing.sm + 4,
            paddingHorizontal: spacing.md,
            opacity: busy ? 0.6 : 1,
          };
        }}
      >
        {busy ? <ActivityIndicator color={colors.textPrimary} /> : <GoogleMark />}
        <Text style={{ color: colors.textPrimary, fontSize: fontSize.body, fontWeight: '600', fontFamily: fontFamily.body }}>Continue with Google</Text>
      </Pressable>
      {note && (
        <AppText variant="small" tone="secondary">
          {note}
        </AppText>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }} aria-hidden>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
        <AppText variant="small" tone="secondary">
          or
        </AppText>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
      </View>
    </View>
  );
}
