/** A visible keyboard-focus outline for web (inset so it is never clipped); nothing on native. Pass the Pressable's `focused` state. */
export function focusRing(focused: boolean | undefined, color: string): Record<string, unknown> {
  if (!focused) return {};
  return { outlineStyle: 'solid', outlineWidth: 2, outlineColor: color, outlineOffset: -2 };
}
