import { HorizontalSelector, type SelectorOption } from './HorizontalSelector';

interface Props<T extends string> {
  label: string;
  options: readonly Pick<SelectorOption<T>, 'value' | 'label' | 'accessibilityLabel' | 'badge'>[];
  value: T;
  onChange: (value: T) => void;
  testIDPrefix: string;
}

/**
 * Text tabs with a forest-green underline that SLIDES to the chosen tab. One row that never wraps: when the tabs cannot fit the row scrolls
 * sideways and the chosen tab is brought into view (see HorizontalSelector). Badges sit at the label's corner.
 */
export function UnderlineTabs<T extends string>(props: Props<T>) {
  return <HorizontalSelector variant="underline" {...props} />;
}
