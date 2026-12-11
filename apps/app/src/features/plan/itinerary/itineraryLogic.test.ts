import { describe, expect, it } from 'vitest';
import { formatTime12, type ActivityRow } from '@tripmate/core';
import { canDeleteActivity, dayLabel, emptyForm, formFromActivity, initialDay, minorToText, normalizeTimeText, timeRangeText, validateForm } from './itineraryLogic';

const row = (o: Partial<ActivityRow> = {}): ActivityRow => ({ id: 'a', trip_id: 't', title: 'Fort', activity_date: '2030-01-02', start_time: '09:00:00', end_time: null, location: null, address: null, lat: null, lng: null, notes: null, estimated_cost_minor: 12050, completed: false, sort_order: 1, created_by: 'u1', created_at: '2030-01-01T00:00:00Z', updated_at: '2030-01-01T00:00:00Z', version: 1, ...o });

describe('itinerary logic', () => {
  it('minorToText', () => { expect(minorToText(null)).toBe(''); expect(minorToText(12000)).toBe('120'); expect(minorToText(12050)).toBe('120.50'); expect(minorToText(5)).toBe('0.05'); });
  it('normalizes times', () => { expect(normalizeTimeText('9:30')).toBe('09:30'); expect(normalizeTimeText('930')).toBe('09:30'); expect(normalizeTimeText('0930')).toBe('09:30'); expect(normalizeTimeText('x')).toBe('x'); });
  it('round-trips a row through the form', () => {
    const f = formFromActivity(row());
    expect(f).toMatchObject({ title: 'Fort', date: '02/01/2030', start: '09:00', end: '', cost: '120.50' });
    const r = validateForm(f);
    expect('input' in r && r.input).toMatchObject({ title: 'Fort', activityDate: '2030-01-02', startTime: '09:00', endTime: null, estimatedCostMinor: 12050 });
  });
  it('requires a title and a real day', () => {
    const r = validateForm({ ...emptyForm('2030-01-02'), title: ' ', date: '31/02/2030' });
    expect('errors' in r && r.errors).toMatchObject({ title: 'Add a title', date: expect.any(String) });
  });
  it('end must not be before start (equal is fine)', () => {
    const base = { ...emptyForm('2030-01-02'), title: 'x' };
    const bad = validateForm({ ...base, start: '10:00', end: '09:00' });
    expect('errors' in bad && bad.errors.end).toMatch(/before the start/);
    expect('input' in validateForm({ ...base, start: '10:00', end: '10:00' })).toBe(true);
    expect('input' in validateForm({ ...base, start: '9:15', end: '1030' })).toBe(true);
  });
  it('rejects a bad cost', () => { const r = validateForm({ ...emptyForm('2030-01-02'), title: 'x', cost: 'abc' }); expect('errors' in r && r.errors.cost).toBeTruthy(); });
  it('delete only for creator or admin', () => { expect(canDeleteActivity(row(), 'u1', false)).toBe(true); expect(canDeleteActivity(row(), 'u2', false)).toBe(false); expect(canDeleteActivity(row(), 'u2', true)).toBe(true); expect(canDeleteActivity(row(), null, false)).toBe(false); });
  it('dayLabel', () => { expect(dayLabel('2030-01-02')).toBe('Wed 2 Jan'); expect(dayLabel('bad')).toBe('bad'); });
  it('initialDay prefers today, then the first day with activities', () => {
    const d = (date: string, n: number) => ({ date, outsideTrip: false, activities: Array(n).fill(row()), estimatedTotalMinor: 0 });
    expect(initialDay([], 'x')).toBeNull();
    expect(initialDay([d('a', 0), d('b', 1)], 'z')).toBe('b');
    expect(initialDay([d('a', 0), d('b', 1)], 'a')).toBe('a');
    expect(initialDay([d('a', 0), d('b', 0)], 'z')).toBe('a');
  });
  it('timeRangeText', () => {
    expect(timeRangeText(row({ end_time: '10:30:00' }), formatTime12)).toBe('9:00 AM - 10:30 AM');
    expect(timeRangeText(row({ start_time: null }), formatTime12)).toBe('');
    expect(timeRangeText(row({ start_time: null, end_time: '10:30' }), formatTime12)).toBe('Until 10:30 AM');
  });
});
