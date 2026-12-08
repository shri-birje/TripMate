import { describe, expect, it } from 'vitest';
import { budgetActionMode } from './budgetEditorMode';

describe('budgetActionMode', () => {
  it('no budget and empty field: save only, disabled, never remove', () => {
    expect(budgetActionMode(null, '')).toBe('save-disabled');
    expect(budgetActionMode(null, '  ')).toBe('save-disabled');
  });
  it('typing an amount: save', () => {
    expect(budgetActionMode(null, '5000')).toBe('save');
    expect(budgetActionMode(500000, '6000')).toBe('save');
  });
  it('budget set and field cleared: remove', () => {
    expect(budgetActionMode(500000, '')).toBe('remove');
  });
});
