import { describe, expect, it } from 'vitest';
import { readTripsWithPendingItems } from './homePending';

type Rows = { data: { trip_id: string }[] | null; error: unknown };
const client = (rep: Rows, rev: Rows, seen: string[] = []) => ({
  from: (table: string) => ({
    select: (cols: string) => {
      seen.push(`${table}:${cols}`);
      const done = (r: Rows) => ({ limit: () => Promise.resolve(r) });
      return { eq: () => done(rep), in: () => done(rev) };
    },
  }),
}) as never;

describe('readTripsWithPendingItems', () => {
  it('asks for trip ids only, in two requests whatever the number of trips, and returns the distinct trips', async () => {
    const seen: string[] = [];
    const set = await readTripsWithPendingItems(client({ data: [{ trip_id: 'a' }, { trip_id: 'a' }], error: null }, { data: [{ trip_id: 'b' }], error: null }, seen));
    expect([...set].sort()).toEqual(['a', 'b']);
    expect(seen).toEqual(['repayments:trip_id', 'repayment_reversals:trip_id']);
  });
  it('is empty when nothing is pending', async () => {
    expect((await readTripsWithPendingItems(client({ data: [], error: null }, { data: [], error: null }))).size).toBe(0);
  });
  it('fails (so Home says it could not load) when either read fails, never a smaller total', async () => {
    await expect(readTripsWithPendingItems(client({ data: null, error: { message: 'x' } }, { data: [], error: null }))).rejects.toThrow();
    await expect(readTripsWithPendingItems(client({ data: [], error: null }, { data: null, error: { message: 'x' } }))).rejects.toThrow();
  });
  it('fails when the answer may have been cut off at the row limit', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ trip_id: `t${i}` }));
    await expect(readTripsWithPendingItems(client({ data: many, error: null }, { data: [], error: null }))).rejects.toThrow(/incomplete/);
  });
});
