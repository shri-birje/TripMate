import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COVER_KEYS, isCoverKey } from './tripCovers';
import { TripCreateSchema, createTripRpcArgs, tripFromRow, type TripRow } from './trip';
import { updateTripRpcArgs, validateTripEdit, type TripFormValues } from './tripEdit';

const credits = JSON.parse(readFileSync(resolve(__dirname, '../../../apps/app/assets/photos/credits.json'), 'utf8')) as { slug: string }[];
const base = { name: 'Goa', destination: 'Goa', startDate: '27/12/2026', endDate: '30/12/2026', description: '', budget: '', currency: 'INR' };
const form: TripFormValues = { name: 'Goa', destination: 'Goa', startDate: '27/12/2026', endDate: '30/12/2026', description: '', budget: '' };

describe('trip covers', () => {
  it('COVER_KEYS equals the credits.json slugs', () => {
    expect([...COVER_KEYS].sort()).toEqual(credits.map((c) => c.slug).sort());
    expect(new Set(COVER_KEYS).size).toBe(COVER_KEYS.length);
    expect(isCoverKey('beach-1')).toBe(true);
    expect(isCoverKey('nope')).toBe(false);
  });

  it('create: cover optional, validated, null by default', () => {
    const ok = TripCreateSchema.parse({ ...base, coverKey: 'beach-1' });
    expect(createTripRpcArgs(ok).p_cover_key).toBe('beach-1');
    expect('p_cover_key' in createTripRpcArgs(TripCreateSchema.parse(base))).toBe(false);
    expect(createTripRpcArgs(TripCreateSchema.parse({ ...base, coverKey: null })).p_cover_key).toBeNull();
    expect(TripCreateSchema.safeParse({ ...base, coverKey: 'nope' }).success).toBe(false);
  });

  it('update args: omitted = unchanged, null = automatic, key = set', () => {
    const edit = (extra: object) => {
      const r = validateTripEdit(form, 'INR');
      if (!r.ok) throw new Error('invalid');
      return updateTripRpcArgs('t', 1, { ...r.data, ...extra });
    };
    expect(Object.keys(edit({}))).not.toContain('p_cover_set');
    expect(edit({ coverKey: null })).toMatchObject({ p_cover_set: true, p_cover_key: null });
    expect(edit({ coverKey: 'beach-1' })).toMatchObject({ p_cover_set: true, p_cover_key: 'beach-1' });
  });

  it('tripFromRow maps cover_key (missing = null)', () => {
    const row = { id: 'a', name: 'n', destination: 'd', start_date: '2026-01-01', end_date: '2026-01-02', description: null, budget_minor: null, currency: 'INR', cover_image_path: null, status: 'active', created_by: 'u', created_at: '', updated_at: '', version: 1 } as TripRow;
    expect(tripFromRow(row).coverKey).toBeNull();
    expect(tripFromRow({ ...row, cover_key: 'beach-1' }).coverKey).toBe('beach-1');
  });
});
