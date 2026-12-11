import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/** A short, firm tap for a long-press that has just taken effect. A phone feature: nothing happens on the website or on a device without haptics. */
export function hapticLongPress(): void {
  if (Platform.OS === 'web') return;
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  } catch {
    /* no haptics on this device */
  }
}

/** A light tick for a selection (a chip, a menu item). */
export function hapticSelect(): void {
  if (Platform.OS === 'web') return;
  try {
    void Haptics.selectionAsync().catch(() => {});
  } catch {
    /* no haptics on this device */
  }
}
