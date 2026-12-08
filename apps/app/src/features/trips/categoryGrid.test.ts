import { describe, expect, it } from 'vitest';
import { NONE_VALUE, buildPickerItems, gridColumns, initialIndex, nextIndex, usesBottomSheet, valueForSelection } from './categoryGrid';

const cats = [
  { key: 'food', name: 'Food', icon: 'utensils' },
  { key: 'stay', name: 'Stay', icon: 'bed' },
  { key: 'misc', name: 'Other', icon: null },
];

describe('buildPickerItems', () => {
  it('puts None first and keeps every category in order', () => {
    const items = buildPickerItems(cats, { includeNone: true });
    expect(items.map((i) => i.value)).toEqual([NONE_VALUE, 'food', 'stay', 'misc']);
    expect(items[0]!.label).toBe('None');
    expect(items[1]).toEqual({ value: 'food', label: 'Food', icon: 'utensils' });
  });
  it('can leave None out', () => {
    expect(buildPickerItems(cats, { includeNone: false }).map((i) => i.value)).toEqual(['food', 'stay', 'misc']);
  });
});

describe('selection', () => {
  const items = buildPickerItems(cats, { includeNone: true });
  it('finds the chosen index, defaulting to 0', () => {
    expect(initialIndex(items, 'stay')).toBe(2);
    expect(initialIndex(items, NONE_VALUE)).toBe(0);
    expect(initialIndex(items, 'nope')).toBe(0);
  });
  it('maps None to null', () => {
    expect(valueForSelection(NONE_VALUE)).toBeNull();
    expect(valueForSelection('food')).toBe('food');
  });
});

describe('layout', () => {
  it('uses 2 columns at 320 px, 3 on a phone, 4 wide, and a sheet below 640', () => {
    expect(gridColumns(288)).toBe(2);
    expect(gridColumns(358)).toBe(3);
    expect(gridColumns(480)).toBe(4);
    expect(usesBottomSheet(320)).toBe(true);
    expect(usesBottomSheet(1024)).toBe(false);
  });
});

describe('nextIndex', () => {
  it('moves and wraps horizontally', () => {
    expect(nextIndex(0, 'ArrowRight', 7, 3)).toBe(1);
    expect(nextIndex(6, 'ArrowRight', 7, 3)).toBe(0);
    expect(nextIndex(0, 'ArrowLeft', 7, 3)).toBe(6);
  });
  it('moves vertically by a row and wraps within the column', () => {
    expect(nextIndex(1, 'ArrowDown', 7, 3)).toBe(4);
    expect(nextIndex(4, 'ArrowDown', 7, 3)).toBe(1);
    expect(nextIndex(5, 'ArrowDown', 7, 3)).toBe(2);
    expect(nextIndex(4, 'ArrowUp', 7, 3)).toBe(1);
    expect(nextIndex(1, 'ArrowUp', 7, 3)).toBe(4);
    expect(nextIndex(2, 'ArrowUp', 7, 3)).toBe(5);
  });
  it('handles Home/End and ignores other keys', () => {
    expect(nextIndex(3, 'Home', 7, 3)).toBe(0);
    expect(nextIndex(3, 'End', 7, 3)).toBe(6);
    expect(nextIndex(3, 'a', 7, 3)).toBeNull();
    expect(nextIndex(0, 'ArrowDown', 0, 3)).toBeNull();
  });
});
