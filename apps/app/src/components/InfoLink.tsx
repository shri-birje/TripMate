import { Pressable } from 'react-native';
import type { ReactNode } from 'react';
import { type InfoPageSlug, useInfoLink } from '../lib/publicSite';
import { focusRing } from './focusRing';
import { useTheme } from '../theme/ThemeProvider';

/** A link to a public information page: new tab on the web (real href), device browser on a phone, in-app page as the documented fallback. */
export function InfoLink({ page, testID, label, children }: { page: InfoPageSlug; testID: string; label: string; children: ReactNode }) {
  const { colors } = useTheme();
  const props = useInfoLink()(page);
  return (
    <Pressable
      testID={testID}
      role="link"
      aria-label={props.href ? `${label} (opens in a new tab)` : label}
      {...(props as object)}
      style={(st) => ({ minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start', ...focusRing((st as { focused?: boolean }).focused, colors.primaryText) })}
    >
      {children}
    </Pressable>
  );
}
