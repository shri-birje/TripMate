import { describe, expect, it } from 'vitest';
import { TripCreateSchema, createTripRpcArgs, tripFromRow, type TripRow } from './trip';
import { updateTripRpcArgs, validateTripEdit, type TripFormValues } from './tripEdit';
import { validate } from './validation';

const input = { name: 'Trip', destination: 'Paris', startDate: '27/12/2026', endDate: '30/12/2026', description: '', budget: '', currency: 'INR' };
const form: TripFormValues = { name: 'Trip', destination: 'Paris', startDate: '27/12/2026', endDate: '30/12/2026', description: '', budget: '' };
const row: TripRow = {
  id: 't1', name: 'T', destination: 'Paris', start_date: '2026-12-27', end_date: '2026-12-30', description: null, budget_minor: null, currency: 'INR',
  cover_image_path: null, status: 'active', created_by: 'u', created_at: 'x', updated_at: 'x', version: 1,
};

describe('trip place data: create', () => {
  it('is optional and absent from the rpc args when not supplied', () => {
    const r = validate(TripCreateSchema, input);
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(createTripRpcArgs(r.data)).some((k) => k.startsWith('p_destination_'))).toBe(false);
  });
  it('sends address and coordinates when supplied', () => {
    const r = validate(TripCreateSchema, { ...input, destinationAddress: ' Paris, France ', destinationLat: 48.85, destinationLng: 2.35 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(createTripRpcArgs(r.data)).toMatchObject({ p_destination_address: 'Paris, France', p_destination_lat: 48.85, p_destination_lng: 2.35 });
  });
  it('refuses out-of-range coordinates, half pairs and long addresses', () => {
    expect(validate(TripCreateSchema, { ...input, destinationLat: 91, destinationLng: 0 }).ok).toBe(false);
    expect(validate(TripCreateSchema, { ...input, destinationLat: 0, destinationLng: -181 }).ok).toBe(false);
    expect(validate(TripCreateSchema, { ...input, destinationLat: 10 }).ok).toBe(false);
    expect(validate(TripCreateSchema, { ...input, destinationLat: 10, destinationLng: null }).ok).toBe(false);
    expect(validate(TripCreateSchema, { ...input, destinationAddress: 'a'.repeat(301) }).ok).toBe(false);
    expect(validate(TripCreateSchema, { ...input, destinationLat: 90, destinationLng: -180 }).ok).toBe(true);
  });
});

describe('trip place data: edit', () => {
  const args = (place?: Parameters<typeof validateTripEdit>[2]) => {
    const r = validateTripEdit(form, 'INR', place);
    if (!r.ok) throw new Error('invalid');
    return updateTripRpcArgs('t1', 1, r.data);
  };
  it('leaves the place unchanged when not supplied', () => {
    expect(args()).not.toHaveProperty('p_destination_place_set');
  });
  it('sets and clears it', () => {
    expect(args({ address: 'Paris, France', lat: 1, lng: 2 })).toMatchObject({ p_destination_address: 'Paris, France', p_destination_lat: 1, p_destination_lng: 2, p_destination_place_set: true });
    expect(args(null)).toMatchObject({ p_destination_address: null, p_destination_lat: null, p_destination_lng: null, p_destination_place_set: true });
  });
  it('refuses a half pair', () => {
    expect(validateTripEdit(form, 'INR', { address: 'x', lat: 1, lng: null }).ok).toBe(false);
  });
});

describe('tripFromRow place data', () => {
  it('maps present and absent values', () => {
    expect(tripFromRow(row)).toMatchObject({ destinationAddress: null, destinationLat: null, destinationLng: null });
    expect(tripFromRow({ ...row, destination_address: 'A', destination_lat: '48.5', destination_lng: 2 })).toMatchObject({ destinationAddress: 'A', destinationLat: 48.5, destinationLng: 2 });
  });
  it('ignores a lone or invalid coordinate', () => {
    expect(tripFromRow({ ...row, destination_lat: 10 })).toMatchObject({ destinationLat: null, destinationLng: null });
    expect(tripFromRow({ ...row, destination_lat: 999, destination_lng: 5 })).toMatchObject({ destinationLat: null, destinationLng: null });
  });
});
