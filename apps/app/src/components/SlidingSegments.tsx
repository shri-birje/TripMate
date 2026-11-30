import { HorizontalSelector, type SelectorOption } from './HorizontalSelector';

interface Props<T extends string> {
  /** Spoken by screen readers, e.g. "Payment status". */
  label: string;
  options: readonly Pick<SelectorOption<T>, 'value' | 'label' | 'count'>[];
  value: T;
  onChange: (value: T) => void;
  testIDPrefix: string;
}

/**
 * A tonal track with a pill that SLIDES under the chosen option, in one row that never wraps and scrolls sideways when it must
 * (see HorizontalSelector). It only picks what to DISPLAY: choosing an option never changes anything stored.
 */
export function SlidingSegments<T extends string>(props: Props<T>) {
  return <HorizontalSelector variant="pill" {...props} />;
}
