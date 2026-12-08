import { Platform } from 'react-native';

/**
 * Typography. Interface, forms and ALL money use a modern sans: Inter on the website (bundled, SIL OFL, see app/+html.tsx and public/fonts), the
 * platform's own sans on phones (Roboto on Android, SF on iOS), so there is nothing to download on a phone. The display face (Fraunces, a soft
 * editorial serif) is used ONLY for the TripMate wordmark and the landing-page hero headings, never for functional screens or numbers.
 */
const WEB_SANS = "Inter, 'Segoe UI', system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif";

export const fontFamily = {
  /** Section and screen titles in the app: the same sans, heavier. */
  heading: Platform.select({ web: WEB_SANS, default: undefined }),
  body: Platform.select({ web: WEB_SANS, default: undefined }),
  /** Brand and landing display headings only. */
  display: Platform.select({ web: "Fraunces, Georgia, 'Times New Roman', serif", ios: 'Georgia', default: 'serif' }),
};
