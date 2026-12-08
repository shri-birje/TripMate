import { View } from 'react-native';
import { AppText } from '../../components/AppText';
import { CheckRow } from '../../components/CheckRow';
import { InfoLink } from '../../components/InfoLink';
import { spacing } from '../../theme/tokens';

export interface ConsentValues {
  terms: boolean;
  privacy: boolean;
}
export const NO_CONSENT: ConsentValues = { terms: false, privacy: false };
/** Both ticks are required. */
export const requiredTicked = (v: ConsentValues) => v.terms && v.privacy;

function DocLink({ page, label, testID }: { page: 'terms' | 'privacy'; label: string; testID: string }) {
  // a public page opens outside this screen (new tab on the web, device browser on a phone), so the form and both ticks are never lost
  return (
    <InfoLink page={page} label={label} testID={testID}>
      <AppText tone="brand" style={{ fontWeight: '600' }}>
        {label}
      </AppText>
    </InfoLink>
  );
}

/**
 * The two required confirmations (Terms, Privacy notice), both UNCHECKED to begin with and kept separate from each other.
 */
export function ConsentChecks({ value, onChange, error }: { value: ConsentValues; onChange: (v: ConsentValues) => void; error?: string | undefined }) {
  const set = (k: keyof ConsentValues) => () => onChange({ ...value, [k]: !value[k] });
  return (
    <View style={{ gap: spacing.xs }} testID="consent-checks">
      <CheckRow testID="consent-terms" label="I accept the Terms of service" checked={value.terms} onToggle={set('terms')} />
      <View style={{ marginLeft: 36, marginTop: -spacing.xs }}>
        <DocLink page="terms" label="Read the Terms of service" testID="consent-terms-link" />
      </View>
      <CheckRow testID="consent-privacy" label="I have read the Privacy notice and agree to TripMate using my information as it describes" checked={value.privacy} onToggle={set('privacy')} />
      <View style={{ marginLeft: 36, marginTop: -spacing.xs }}>
        <DocLink page="privacy" label="Read the Privacy notice" testID="consent-privacy-link" />
      </View>
      {error && (
        <AppText variant="small" tone="error" testID="consent-error" aria-live="polite">
          {error}
        </AppText>
      )}
    </View>
  );
}
