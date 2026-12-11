import { describe, expect, it } from 'vitest';
import {
  ActivityInputSchema, PackingItemInputSchema, PACKING_TEMPLATES, PollInputSchema, TaskInputSchema, activityProgress, addActivityRpcArgs, addDays, applyTemplateRpcArgs,
  assigneeLabel, canClosePoll, canVote, compareActivities, eligibleVoterCount, estimatedTotalMinor, filterTasks, formatTime12, getPackingTemplate, groupActivitiesByDay,
  groupByCategory, isTaskOverdue, isTimeRangeValid, isWithinTrip, leadingOptions, missingTemplateItems, moveId, normalizeTime, packingProgress, participationPercent,
  pollView, progressText, sortTasks, taskCounts, timeToMinutes, tripDays, updateActivityRpcArgs, votePercentages, type ActivityRow, type PollResultRow, type TaskRow,
} from './index';

const act = (o: Partial<ActivityRow>): ActivityRow => ({
  id: 'a', trip_id: 't', title: 'T', activity_date: '2026-12-28', start_time: null, end_time: null, location: null, address: null, lat: null, lng: null, notes: null,
  estimated_cost_minor: null, completed: false, sort_order: 0, created_by: 'u', created_at: '2026-12-01T00:00:00Z', updated_at: '', version: 1, ...o,
});
const task = (o: Partial<TaskRow>): TaskRow => ({
  id: 'x', trip_id: 't', title: 'T', description: null, assigned_member_id: null, due_date: null, completed: false, completed_at: null, created_by: 'u',
  created_at: '2026-12-01T00:00:00Z', updated_by: null, updated_at: '', version: 1, ...o,
});

describe('itinerary helpers', () => {
  it('tripDays inclusive, invalid and reversed', () => {
    expect(tripDays('2026-12-30', '2027-01-01')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
    expect(tripDays('2026-12-30', '2026-12-30')).toEqual(['2026-12-30']);
    expect(tripDays('2026-12-31', '2026-12-30')).toEqual([]);
    expect(tripDays('2026-02-30', '2026-03-01')).toEqual([]);
    expect(tripDays('2028-02-28', '2028-03-01')).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isWithinTrip('2026-12-31', '2026-12-30', '2027-01-01')).toBe(true);
    expect(isWithinTrip('2026-12-29', '2026-12-30', '2027-01-01')).toBe(false);
  });
  it('time helpers', () => {
    expect(timeToMinutes('09:30')).toBe(570);
    expect(timeToMinutes('09:30:00')).toBe(570);
    expect(timeToMinutes('24:00')).toBeNull();
    expect(timeToMinutes('9:30')).toBeNull();
    expect(normalizeTime('09:30:00')).toBe('09:30');
    expect(normalizeTime('bad')).toBeNull();
    expect(isTimeRangeValid('10:00', '09:59')).toBe(false);
    expect(isTimeRangeValid('10:00', '10:00')).toBe(true);
    expect(isTimeRangeValid(null, '10:00')).toBe(true);
    expect(isTimeRangeValid('x', null)).toBe(false);
    expect([formatTime12('00:05'), formatTime12('12:00'), formatTime12('13:45'), formatTime12('x')]).toEqual(['12:05 AM', '12:00 PM', '1:45 PM', '']);
  });
  it('schema mirrors DB limits and normalises', () => {
    const ok = ActivityInputSchema.safeParse({ title: '  Fort ', activityDate: '2026-12-28', startTime: '09:00:00', estimatedCostMinor: 1500, location: ' ' });
    expect(ok.success && ok.data).toMatchObject({ title: 'Fort', startTime: '09:00', endTime: null, location: null, estimatedCostMinor: 1500, lat: null });
    const bad = (x: object) => ActivityInputSchema.safeParse({ title: 'T', activityDate: '2026-12-28', ...x }).success;
    expect(bad({})).toBe(true);
    expect(bad({ title: '' })).toBe(false);
    expect(bad({ title: 'x'.repeat(121) })).toBe(false);
    expect(bad({ activityDate: '2026-02-30' })).toBe(false);
    expect(bad({ startTime: '10:00', endTime: '09:00' })).toBe(false);
    expect(bad({ estimatedCostMinor: 12.5 })).toBe(false);
    expect(bad({ estimatedCostMinor: -1 })).toBe(false);
    expect(bad({ estimatedCostMinor: 1_000_000_000_001 })).toBe(false);
    expect(bad({ lat: 10 })).toBe(false);
    expect(bad({ lat: 91, lng: 0 })).toBe(false);
    expect(bad({ lat: 10, lng: 20 })).toBe(true);
    expect(bad({ notes: 'n'.repeat(2001) })).toBe(false);
  });
  it('rpc args use the exact parameter names', () => {
    const a = ActivityInputSchema.parse({ title: 'T', activityDate: '2026-12-28' });
    expect(Object.keys(addActivityRpcArgs('t', a))).toEqual(['p_trip_id', 'p_title', 'p_activity_date', 'p_start_time', 'p_end_time', 'p_location', 'p_address', 'p_lat', 'p_lng', 'p_notes', 'p_estimated_cost_minor']);
    expect(updateActivityRpcArgs('t', 'id', 3, a)).toMatchObject({ p_trip_id: 't', p_activity_id: 'id', p_expected_version: 3 });
  });
  it('groups by day, flags out-of-range days, keeps everything, orders manually', () => {
    const list = [
      act({ id: '1', activity_date: '2026-12-28', sort_order: 1, estimated_cost_minor: 1000 }),
      act({ id: '2', activity_date: '2026-12-28', sort_order: 0, estimated_cost_minor: 250 }),
      act({ id: '3', activity_date: '2026-11-01' }),
      act({ id: '4', activity_date: '2027-02-01', estimated_cost_minor: 5 }),
    ];
    const days = groupActivitiesByDay(list, '2026-12-27', '2026-12-29');
    expect(days.map((d) => [d.date, d.outsideTrip])).toEqual([['2026-11-01', true], ['2026-12-27', false], ['2026-12-28', false], ['2026-12-29', false], ['2027-02-01', true]]);
    expect(days[2]!.activities.map((a) => a.id)).toEqual(['2', '1']);
    expect(days[2]!.estimatedTotalMinor).toBe(1250);
    expect(days.flatMap((d) => d.activities)).toHaveLength(4);
    expect(estimatedTotalMinor(list)).toBe(1255);
    expect(estimatedTotalMinor([])).toBe(0);
    expect(() => estimatedTotalMinor([act({ estimated_cost_minor: Number.MAX_SAFE_INTEGER }), act({ estimated_cost_minor: 2 })])).toThrow();
    expect(compareActivities(act({ id: 'a' }), act({ id: 'b' }))).toBeLessThan(0);
    expect(activityProgress([act({ completed: true }), act({})])).toEqual({ total: 2, completed: 1 });
    expect(moveId(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveId(['a', 'b', 'c'], 0, 99)).toEqual(['b', 'c', 'a']);
    expect(moveId(['a'], 5, 0)).toEqual(['a']);
  });
});

describe('packing', () => {
  it('schema and progress', () => {
    expect(PackingItemInputSchema.parse({ name: ' Hat ' })).toEqual({ name: 'Hat', quantity: 1, category: null });
    expect(PackingItemInputSchema.safeParse({ name: 'h', quantity: 0 }).success).toBe(false);
    expect(PackingItemInputSchema.safeParse({ name: 'h', quantity: 1000 }).success).toBe(false);
    expect(PackingItemInputSchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
    expect(packingProgress([])).toEqual({ total: 0, packed: 0, remaining: 0, percent: 0 });
    expect(packingProgress([{ packed: true }, { packed: false }, { packed: false }])).toEqual({ total: 3, packed: 1, remaining: 2, percent: 33 });
    expect(groupByCategory([{ category: null }, { category: 'B' }, { category: 'A' }]).map((g) => g.category)).toEqual(['A', 'B', 'Other']);
  });
  it('four templates with stable, unique, prefixed keys', () => {
    expect(PACKING_TEMPLATES.map((t) => t.key)).toEqual(['general', 'beach', 'trekking', 'international']);
    const all = PACKING_TEMPLATES.flatMap((t) => t.items.map((i) => i.key));
    expect(new Set(all).size).toBe(all.length);
    for (const t of PACKING_TEMPLATES) for (const i of t.items) {
      expect(i.key.startsWith(`${t.key}.`)).toBe(true);
      expect(i.key).toMatch(/^[a-z]+\.[a-z0-9_]{1,40}$/);
      expect(PackingItemInputSchema.safeParse(i).success).toBe(true);
    }
    expect(PACKING_TEMPLATES.every((t) => t.items.length >= 8 && t.items.length <= 60)).toBe(true);
  });
  it('missingTemplateItems is idempotent and rpc args shape', () => {
    const beach = getPackingTemplate('beach')!;
    expect(getPackingTemplate('nope')).toBeNull();
    const have = beach.items.slice(0, 2).map((i) => ({ template_key: i.key }));
    expect(missingTemplateItems(beach, have)).toHaveLength(beach.items.length - 2);
    expect(missingTemplateItems(beach, [...have, ...beach.items.map((i) => ({ template_key: i.key })), { template_key: null }])).toEqual([]);
    expect(Object.keys(applyTemplateRpcArgs('t', 'personal', beach))).toEqual(['p_trip_id', 'p_scope', 'p_template_key', 'p_items']);
  });
});

describe('tasks', () => {
  it('overdue rule uses the supplied today', () => {
    const t = task({ due_date: '2026-12-09' });
    expect(isTaskOverdue(t, '2026-12-10')).toBe(true);
    expect(isTaskOverdue(task({ due_date: '2026-12-10' }), '2026-12-10')).toBe(false);
    expect(isTaskOverdue({ ...t, completed: true }, '2026-12-10')).toBe(false);
    expect(isTaskOverdue(task({}), '2026-12-10')).toBe(false);
    expect(isTaskOverdue(t, 'garbage')).toBe(false);
  });
  it('filters, sorting, counts, labels', () => {
    const ts = [task({ id: '1', assigned_member_id: 'me', due_date: '2026-12-20' }), task({ id: '2', assigned_member_id: 'me', completed: true, completed_at: '2026-12-02T00:00:00Z' }),
      task({ id: '3', due_date: '2026-12-01' }), task({ id: '4' })];
    expect(filterTasks(ts, 'all', 'me')).toHaveLength(4);
    expect(filterTasks(ts, 'completed', 'me').map((t) => t.id)).toEqual(['2']);
    expect(filterTasks(ts, 'assigned_to_me', 'me').map((t) => t.id)).toEqual(['1']);
    expect(filterTasks(ts, 'assigned_to_me', null)).toEqual([]);
    expect(sortTasks(ts).map((t) => t.id)).toEqual(['3', '1', '4', '2']);
    expect(taskCounts(ts, '2026-12-10', 'me')).toEqual({ open: 3, overdue: 1, assigned_to_me: 1, completed: 1 });
    expect(TaskInputSchema.safeParse({ title: 'x', dueDate: '2026-02-31' }).success).toBe(false);
    expect(TaskInputSchema.parse({ title: ' x ' })).toEqual({ title: 'x', description: null, assignedMemberId: null, dueDate: null });
    expect(assigneeLabel(null, null)).toBe('Unassigned');
    expect(assigneeLabel({ display_name: 'Kim', status: 'active' }, 'k')).toBe('Kim');
    expect(assigneeLabel({ display_name: 'Kim', status: 'left' }, 'k')).toBe('Former member');
    expect(assigneeLabel(undefined, 'k')).toBe('Former member');
  });
});

describe('polls', () => {
  it('percentages always sum to 100 (largest remainder)', () => {
    expect(votePercentages([1, 1, 1])).toEqual([34, 33, 33]);
    expect(votePercentages([0, 0])).toEqual([0, 0]);
    expect(votePercentages([5])).toEqual([100]);
    expect(votePercentages([2, 1])).toEqual([67, 33]);
    expect(votePercentages([1, 2, 4])).toEqual([14, 29, 57]);
    for (let n = 0; n < 300; n++) {
      const c = Array.from({ length: 2 + (n % 9) }, (_, i) => (n * 7 + i * 13) % 11);
      const p = votePercentages(c);
      const total = c.reduce((a, b) => a + b, 0);
      expect(p.reduce((a, b) => a + b, 0)).toBe(total === 0 ? 0 : 100);
      p.forEach((x, i) => expect(Math.abs(x - (c[i]! * 100) / (total || 1))).toBeLessThan(1));
    }
  });
  it('view model, participation, leaders, eligibility and permissions', () => {
    const r: PollResultRow = { poll_id: 'p', question: 'Q', status: 'open', created_by: 'u1', created_at: '', closed_at: null,
      options: [{ option_id: 'a', label: 'A', position: 0, votes: 2 }, { option_id: 'b', label: 'B', position: 1, votes: 2 }, { option_id: 'c', label: 'C', position: 2, votes: 0 }],
      total_votes: 4, my_option_id: null, eligible_voters: 5, eligible_voted: 3 };
    const v = pollView(r);
    expect(v.options.map((o) => o.percent)).toEqual([50, 50, 0]);
    expect(v.options.filter((o) => o.isLeading).map((o) => o.option_id)).toEqual(['a', 'b']);
    expect(v.participationPercent).toBe(60);
    expect(v.awaitingMyVote).toBe(true);
    expect(leadingOptions([{ option_id: 'a', votes: 0 }])).toEqual([]);
    expect(participationPercent(1, 0)).toBe(0);
    expect(participationPercent(9, 3)).toBe(100);
    const members = [{ user_id: 'u', status: 'active' }, { user_id: null, status: 'active' }, { user_id: 'x', status: 'left' }];
    expect(eligibleVoterCount(members)).toBe(1);
    expect(canVote(r, false, members[0]!)).toBe(true);
    expect(canVote(r, false, members[1]!)).toBe(false);
    expect(canVote(r, true, members[0]!)).toBe(false);
    expect(canVote({ status: 'closed' }, false, members[0]!)).toBe(false);
    expect(canClosePoll(r, false, 'u1', 'member')).toBe(true);
    expect(canClosePoll(r, false, 'u2', 'member')).toBe(false);
    expect(canClosePoll(r, false, 'u2', 'admin')).toBe(true);
    expect(canClosePoll(r, true, 'u1', 'admin')).toBe(false);
  });
  it('input schema: 2..10 unique options', () => {
    const q = (options: string[]) => PollInputSchema.safeParse({ question: 'Q?', options }).success;
    expect(q(['a'])).toBe(false);
    expect(q(['a', 'b'])).toBe(true);
    expect(q(Array.from({ length: 10 }, (_, i) => `o${i}`))).toBe(true);
    expect(q(Array.from({ length: 11 }, (_, i) => `o${i}`))).toBe(false);
    expect(q(['a', 'A'])).toBe(false);
    expect(q(['a', ' '])).toBe(false);
    expect(PollInputSchema.safeParse({ question: '', options: ['a', 'b'] }).success).toBe(false);
  });
  it('summary text', () => {
    expect(progressText(0, 0)).toBe('Nothing yet');
    expect(progressText(3, 10)).toBe('3 of 10');
  });
});
