import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let uploadError: { message: string } | null = null;
let rpcError: { message: string } | null = null;
let rpcPrev: string | null = null;
let removeThrows = false;
vi.mock('../../lib/supabase', () => ({
  supabase: {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => { calls.push(`upload ${bucket} ${path}`); return { error: uploadError }; },
        remove: async (paths: string[]) => { calls.push(`remove ${paths.join(',')}`); if (removeThrows) throw new Error('offline'); return { error: null }; },
        createSignedUrl: async (path: string, s: number) => ({ data: { signedUrl: `https://signed/${path}?t=${s}` }, error: null }),
      }),
    },
    rpc: async (fn: string, args: { p_path: string | null }) => { calls.push(`rpc ${fn} ${args.p_path}`); return rpcError ? { data: null, error: rpcError } : { data: [{ previous_path: rpcPrev, cover_image_path: args.p_path }], error: null }; },
  },
}));
vi.mock('../auth/AuthProvider', () => ({ useUserId: () => 'u' }));

import { CoverError, clearTripCover, setTripCover, signedCoverUrl } from './coverPhotoApi';
import { COVER_PATH_PATTERN, classifyCoverError, tripCoverObjectPath } from './coverPhotoService';

const TRIP = '11111111-1111-4111-8111-111111111111';
const NAME = '22222222-2222-4222-8222-222222222222';
const NEW = `${TRIP}/${NAME}.jpg`;
const OLD = `${TRIP}/33333333-3333-4333-8333-333333333333.jpg`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff]);

beforeEach(() => { calls.length = 0; uploadError = null; rpcError = null; rpcPrev = null; removeThrows = false; });

describe('cover path', () => {
  it('is always inside the trip folder, lower-case, and matches the server pattern', () => {
    expect(tripCoverObjectPath(TRIP.toUpperCase(), NAME.toUpperCase())).toBe(NEW);
    expect(COVER_PATH_PATTERN.test(NEW)).toBe(true);
    for (const bad of [`${TRIP}/x.jpg`, `${TRIP}/${NAME}.png`, `${TRIP}/a/${NAME}.jpg`, `../${NAME}.jpg`, `${NAME}.jpg`]) expect(COVER_PATH_PATTERN.test(bad)).toBe(false);
  });
});

describe('replace order: upload, then point the trip at it, then delete the old file', () => {
  it('happy path deletes the previous file last', async () => {
    rpcPrev = OLD;
    expect(await setTripCover(TRIP, JPEG, NAME)).toBe(NEW);
    expect(calls).toEqual([`upload trip-covers ${NEW}`, `rpc set_trip_cover_photo ${NEW}`, `remove ${OLD}`]);
  });
  it('first cover: nothing to delete', async () => {
    await setTripCover(TRIP, JPEG, NAME);
    expect(calls).toEqual([`upload trip-covers ${NEW}`, `rpc set_trip_cover_photo ${NEW}`]);
  });
  it('a failed upload never touches the trip and keeps the old cover', async () => {
    uploadError = { message: 'boom' };
    await expect(setTripCover(TRIP, JPEG, NAME)).rejects.toBeInstanceOf(CoverError);
    expect(calls).toEqual([`upload trip-covers ${NEW}`]);
  });
  it('a refused database update deletes the NEW file and keeps the old cover', async () => {
    rpcError = { message: 'not_admin' };
    rpcPrev = OLD;
    await expect(setTripCover(TRIP, JPEG, NAME)).rejects.toMatchObject({ kind: 'not_admin' });
    expect(calls).toEqual([`upload trip-covers ${NEW}`, `rpc set_trip_cover_photo ${NEW}`, `remove ${NEW}`]);
    expect(calls).not.toContain(`remove ${OLD}`);
  });
  it('an archived trip says so', async () => {
    rpcError = { message: 'trip_archived' };
    await expect(setTripCover(TRIP, JPEG, NAME)).rejects.toMatchObject({ kind: 'archived' });
  });
  it('a failure deleting the old file does not fail the change', async () => {
    rpcPrev = OLD;
    removeThrows = true;
    await expect(setTripCover(TRIP, JPEG, NAME)).resolves.toBe(NEW);
  });
  it('a network problem is reported as such, in plain words', async () => {
    uploadError = { message: 'Failed to fetch' };
    await expect(setTripCover(TRIP, JPEG, NAME)).rejects.toMatchObject({ kind: 'network', message: expect.stringContaining('unchanged') });
  });
});

describe('remove and signed links', () => {
  it('removing clears the pointer first, then deletes the file', async () => {
    rpcPrev = OLD;
    await clearTripCover(TRIP);
    expect(calls).toEqual(['rpc set_trip_cover_photo null', `remove ${OLD}`]);
  });
  it('a refused removal deletes nothing', async () => {
    rpcError = { message: 'not_admin' };
    await expect(clearTripCover(TRIP)).rejects.toBeInstanceOf(CoverError);
    expect(calls).toEqual(['rpc set_trip_cover_photo null']);
  });
  it('signed links last an hour', async () => {
    expect(await signedCoverUrl(NEW)).toBe(`https://signed/${NEW}?t=900`);
  });
  it('classifies server messages', () => {
    expect(classifyCoverError('Failed to fetch')).toBe('network');
    expect(classifyCoverError('new row violates row-level security policy')).toBe('not_admin');
    expect(classifyCoverError('trip_archived')).toBe('archived');
    expect(classifyCoverError('???')).toBe('save');
  });
});
