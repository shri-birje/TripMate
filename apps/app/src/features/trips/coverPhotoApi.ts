import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { pruneFolder } from '../../lib/storagePrune';
import { COVER_BUCKET, COVER_PATH_PATTERN, COVER_SIGNED_URL_SECONDS, classifyCoverError, coverFailureMessage, tripCoverObjectPath, type CoverFailure } from './coverPhotoService';
import { tripDetailsKey } from './tripDetailsApi';
import { tripsKey } from './tripApi';

/**
 * Trip cover photograph calls. Everything runs under the signed-in person's own session; the Storage policies and set_trip_cover_photo()
 * (migration #27) decide who may do what. The picture is shown through a short-lived signed link that is never stored.
 *
 * Replace order (a failure at any step leaves the old cover in place): 1. upload the NEW file; 2. set_trip_cover_photo(new path); 3. delete the
 * OLD file (best effort). If step 2 fails the new file is deleted again. A failure at step 3 only leaves a harmless unreferenced file.
 */
interface StorageClient {
  storage: {
    from(bucket: string): {
      upload(path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }): PromiseLike<{ error: { message: string } | null }>;
      remove(paths: string[]): PromiseLike<{ error: { message: string } | null }>;
      list?(folder: string, options: { limit: number }): PromiseLike<{ data: { name: string }[] | null; error: unknown }>;
      createSignedUrl(path: string, expiresIn: number): PromiseLike<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
    };
  };
  rpc(fn: 'set_trip_cover_photo', args: { p_trip_id: string; p_path: string | null }): PromiseLike<{ data: { previous_path: string | null; cover_image_path: string | null }[] | null; error: { message: string } | null }>;
}
const client = supabase as unknown as StorageClient | null;

export class CoverError extends Error {
  constructor(public readonly kind: CoverFailure, message: string) {
    super(message);
    this.name = 'CoverError';
  }
}
const fail = (kind: CoverFailure) => new CoverError(kind, coverFailureMessage(kind));

async function tryRemove(path: string): Promise<void> {
  try {
    await client?.storage.from(COVER_BUCKET).remove([path]);
  } catch {
    /* best effort */
  }
}

export async function setTripCover(tripId: string, jpeg: Uint8Array, uniqueName: string): Promise<string> {
  if (!client) throw fail('network');
  const path = tripCoverObjectPath(tripId, uniqueName);
  if (!COVER_PATH_PATTERN.test(path)) throw fail('upload');
  try {
    const up = await client.storage.from(COVER_BUCKET).upload(path, jpeg, { contentType: 'image/jpeg', upsert: false });
    if (up.error) throw fail(classifyCoverError(up.error.message) === 'network' ? 'network' : classifyCoverError(up.error.message) === 'not_admin' ? 'not_admin' : 'upload');
  } catch (e) {
    if (e instanceof CoverError) throw e;
    throw fail(classifyCoverError(e instanceof Error ? e.message : ''));
  }
  let previous: string | null = null;
  try {
    const r = await client.rpc('set_trip_cover_photo', { p_trip_id: tripId, p_path: path });
    if (r.error) {
      await tryRemove(path);
      const kind = classifyCoverError(r.error.message);
      throw fail(kind === 'save' ? 'save' : kind);
    }
    previous = r.data?.[0]?.previous_path ?? null;
  } catch (e) {
    if (e instanceof CoverError) throw e;
    await tryRemove(path);
    throw fail(classifyCoverError(e instanceof Error ? e.message : ''));
  }
  if (previous && previous !== path) await tryRemove(previous);
  await pruneFolder(client.storage.from(COVER_BUCKET), tripId, path); // sweep older leftovers (the server caps the folder)
  return path;
}

export async function clearTripCover(tripId: string): Promise<void> {
  if (!client) throw fail('network');
  let previous: string | null = null;
  try {
    const r = await client.rpc('set_trip_cover_photo', { p_trip_id: tripId, p_path: null });
    if (r.error) {
      const kind = classifyCoverError(r.error.message);
      throw fail(kind === 'save' ? 'remove' : kind);
    }
    previous = r.data?.[0]?.previous_path ?? null;
  } catch (e) {
    if (e instanceof CoverError) throw e;
    throw fail(classifyCoverError(e instanceof Error ? e.message : '') === 'network' ? 'network' : 'remove');
  }
  if (previous) await tryRemove(previous);
  await pruneFolder(client.storage.from(COVER_BUCKET), tripId, null);
}

export async function signedCoverUrl(path: string): Promise<string | null> {
  if (!client) return null;
  try {
    const r = await client.storage.from(COVER_BUCKET).createSignedUrl(path, COVER_SIGNED_URL_SECONDS);
    return r.error || !r.data ? null : r.data.signedUrl;
  } catch {
    return null;
  }
}

/**
 * The signed link for a trip's custom cover, or null (no custom cover, not allowed, or unreachable: the automatic cover is shown instead).
 * The stored path is unique per upload, so the link is cached by path for 50 minutes (the link itself lasts 60) and a replaced photo gets a new key.
 */
export function useTripCoverUrl(path: string | null) {
  const userId = useUserId();
  return useQuery<string | null>({
    queryKey: ['trip-cover-url', userId, path],
    enabled: userId !== null && path !== null && COVER_PATH_PATTERN.test(path ?? ''),
    staleTime: 12 * 60_000, // re-signed before the 15-minute link expires
    gcTime: 14 * 60_000,
    retry: 1,
    queryFn: () => signedCoverUrl(path!),
  });
}

export function useCoverMutations(tripId: string) {
  const userId = useUserId();
  const qc = useQueryClient();
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: tripDetailsKey(userId, tripId) }), qc.invalidateQueries({ queryKey: tripsKey(userId) })]);
  const set = useMutation<string, CoverError, { jpeg: Uint8Array; uniqueName: string }>({
    mutationFn: (v) => setTripCover(tripId, v.jpeg, v.uniqueName),
    onSettled: () => refresh(),
  });
  const clear = useMutation<void, CoverError, void>({
    mutationFn: () => clearTripCover(tripId),
    onSettled: () => refresh(),
  });
  return { set, clear };
}
