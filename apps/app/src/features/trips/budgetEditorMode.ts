/** What the amount editor's single action button should be. 'remove' only exists when a budget is set and the field was cleared. */
export type BudgetActionMode = 'save' | 'save-disabled' | 'remove';

export function budgetActionMode(current: number | null, text: string): BudgetActionMode {
  if (text.trim() !== '') return 'save';
  return current === null ? 'save-disabled' : 'remove';
}
