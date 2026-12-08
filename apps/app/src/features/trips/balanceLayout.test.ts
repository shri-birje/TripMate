import { describe, expect, it } from 'vitest';
import { balanceLayout } from './balanceLayout';

describe('balanceLayout: one decision for the whole list', () => {
  it('uses side by side on a normal phone with ordinary amounts', () => {
    expect(balanceLayout({ availableWidth: 330, fontScale: 1, amounts: ['₹400', '₹1,200'] })).toBe('side');
  });
  it('a long amount anywhere in the list stacks every card, not just its own', () => {
    const amounts = ['₹400', '₹1,466.88', '₹12,34,567.89'];
    expect(balanceLayout({ availableWidth: 290, fontScale: 1, amounts })).toBe('stacked');
    expect(balanceLayout({ availableWidth: 290, fontScale: 1, amounts: ['₹400'] })).toBe('side');
    // the same list gives the same answer whichever card is asked about, because only the list is an input
    expect(balanceLayout({ availableWidth: 290, fontScale: 1, amounts: [...amounts].reverse() })).toBe('stacked');
  });
  it('the same amounts that fit on a wide screen stack on a narrow one', () => {
    expect(balanceLayout({ availableWidth: 700, fontScale: 1, amounts: ['₹1,466.88'] })).toBe('side');
    expect(balanceLayout({ availableWidth: 250, fontScale: 1, amounts: ['₹1,466.88'] })).toBe('stacked');
  });
  it('large accessibility fonts stack', () => {
    expect(balanceLayout({ availableWidth: 330, fontScale: 1, amounts: ['₹400'] })).toBe('side');
    expect(balanceLayout({ availableWidth: 330, fontScale: 2, amounts: ['₹400'] })).toBe('stacked');
  });
  it('an empty list and a font scale below 1 do not throw', () => {
    expect(balanceLayout({ availableWidth: 330, fontScale: 0.8, amounts: [] })).toBe('side');
  });
});
