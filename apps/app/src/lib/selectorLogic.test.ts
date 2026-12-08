import { describe, expect, it } from 'vitest';
import { nextIndexForKey, scrollOffsetToReveal } from './selectorLogic';

describe('nextIndexForKey', () => {
  it('moves and wraps with arrows', () => {
    expect(nextIndexForKey('ArrowRight', 0, 5)).toBe(1);
    expect(nextIndexForKey('ArrowRight', 4, 5)).toBe(0);
    expect(nextIndexForKey('ArrowLeft', 0, 5)).toBe(4);
  });
  it('handles Home/End and ignores other keys', () => {
    expect(nextIndexForKey('Home', 3, 5)).toBe(0);
    expect(nextIndexForKey('End', 1, 5)).toBe(4);
    expect(nextIndexForKey('a', 1, 5)).toBeNull();
    expect(nextIndexForKey('Home', 0, 0)).toBeNull();
  });
});

describe('scrollOffsetToReveal', () => {
  it('returns null when fully visible', () => {
    expect(scrollOffsetToReveal(20, 80, 300, 0, 600)).toBeNull();
  });
  it('centers a hidden item and clamps to the content', () => {
    expect(scrollOffsetToReveal(500, 100, 300, 0, 600)).toBe(300);
    expect(scrollOffsetToReveal(250, 100, 300, 0, 900)).toBe(150);
    expect(scrollOffsetToReveal(0, 100, 300, 400, 900)).toBe(0);
  });
  it('treats a half-visible item as hidden', () => {
    expect(scrollOffsetToReveal(250, 100, 300, 0, 900)).not.toBeNull();
  });
});
