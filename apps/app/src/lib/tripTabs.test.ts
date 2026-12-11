import { describe, expect, it } from 'vitest';
import { TAB_OPTIONS, parseTab } from './tripTabs';

describe('Trip Details tabs', () => {
  it('has the four tabs in order', () => expect(TAB_OPTIONS.map((t) => t.label)).toEqual(['Overview', 'Members', 'Plan', 'About']));
  it('opens the named tab, and Overview for anything else (deep links stay safe)', () => {
    expect(parseTab('members')).toBe('members');
    expect(parseTab('plan')).toBe('plan');
    expect(parseTab('about')).toBe('about');
    for (const v of [undefined, '', 'overview', 'MEMBERS', 'expenses', '__proto__']) expect(parseTab(v)).toBe('overview');
  });
});
