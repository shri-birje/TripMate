import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';
import { pruneFolder } from '../../lib/storagePrune';
import { AVATAR_BUCKET, AVATAR_PATH_PATTERN, AVATAR_SIGNED_URL_SECONDS, avatarFailureMessage, avatarObjectPath } from './avatarService';
import { profileKey } from './profileApi';

/**
 * Profile-photo storage calls (M8). Every call goes through the signed-in person's own session; the Storage policies (migration #17) decide
 * what is allowed. A photo is shown through a short-lived signed URL that is never saved to disk or to the database.
 *
 * Replace order: upload the NEW object first, then point `profiles.avatar_path` at it, then remove the OLD object (best effort). If the
 * profile update fails the new object is removed and the old photo stays. If the old-object removal fails a harmless file is left behind,
 * which the periodic cleanup can remove; the person never sees a broken photo.
 */
interface StorageClient {
  storage: {
    from(bucket: string): {
      upload(path: string, body: Blob | ArrayBuffer | Uint8Array, options: { contentType: string; upsert: boolean }): PromiseLike<{ error: { message: string } | null }>;
      remove(paths: string[]): PromiseLike<{ error: { message: string } | null }>;
      list?(folder: string, options: { limit: number }): PromiseLike<{ data: { name: string }[] | null; error: unknown }>;
      createSignedUrl(path: string, expiresIn: number): PromiseLike<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
    };
  };
  rpc(fn: 'list_trip_member_avatars', args: Record<string, unknown>): PromiseLike<{ data: { member_id: string; avatar_path: string }[] | null; error: { message: string } | null }>;
  from(table: 'profiles'): {
    update(values: Record<string, unknown>): { eq(column: string, value: string): PromiseLike<{ error: { message: string } | null }> };
    select(columns: string): { eq(column: string, value: string): { maybeSingle(): PromiseLike<{ data: { avatar_path: string | null } | null; error: { message: string } | null }> } };
  };
}
const client = supabase as unknown as StorageClient | null;

export class AvatarError extends Error {
  constructor(public readonly kind: 'upload' | 'remove' | 'read' | 'network', message: string) {
    super(message);
    this.name = 'AvatarError';
  }
}

const isNetwork = (m: string) => /failed to fetch|network request failed|load failed|networkerror/i.test(m);

/** Removes one stored photo; a failure is ignored on purpose (a leftover file is harmless and never shown). */
async function tryRemove(path: string): Promise<void> {
  try {
    await client?.storage.from(AVATAR_BUCKET).remove([path]);
  } catch {
    /* best effort */
  }
}

/** Uploads a re-encoded JPEG for `userId`, makes it the profile photo, and removes the previous one. Returns the new path. */
export async function setAvatar(userId: string, jpeg: Uint8Array, uniqueName: string, previousPath: string | null): Promise<string> {
  if (!client) throw new AvatarError('network', avatarFailureMessage('network'));
  const path = avatarObjectPath(userId, uniqueName);
  if (!AVATAR_PATH_PATTERN.test(path)) throw new AvatarError('upload', avatarFailureMessage('upload'));
  let up: { error: { message: string } | null };
  try {
    up = await client.storage.from(AVATAR_BUCKET).upload(path, jpeg, { contentType: 'image/jpeg', upsert: false });
  } catch (e) {
    throw new AvatarError(isNetwork(e instanceof Error ? e.message : '') ? 'network' : 'upload', avatarFailureMessage(isNetwork(e instanceof Error ? e.message : '') ? 'network' : 'upload'));
  }
  if (up.error) throw new AvatarError(isNetwork(up.error.message) ? 'network' : 'upload', avatarFailureMessage(isNetwork(up.error.message) ? 'network' : 'upload'));

  const row = await client.from('profiles').update({ avatar_path: path }).eq('id', userId);
  if (row.error) {
    // the profile did not change, so the new object is not used: remove it and keep the old photo
    await tryRemove(path);
    throw new AvatarError('upload', avatarFailureMessage('upload'));
  }
  if (previousPath && previousPath !== path) {
    await tryRemove(previousPath); // best effort: a leftover file is harmless
  }
  await pruneFolder(client.storage.from(AVATAR_BUCKET), userId, path); // sweep any older leftovers (the server caps the folder)
  return path;
}

/** Removes the photo: clears the profile's path first, then deletes the file (best effort). */
export async function clearAvatar(userId: string, currentPath: string | null): Promise<void> {
  if (!client) throw new AvatarError('network', avatarFailureMessage('network'));
  const row = await client.from('profiles').update({ avatar_path: null }).eq('id', userId);
  if (row.error) throw new AvatarError('remove', avatarFailureMessage('remove'));
  if (currentPath) await tryRemove(currentPath);
}

// A signed link lives 15 minutes; one is reused for 12 of them, and several avatars asking for the same photo at once share one request.
// The cache is emptied on sign-out, so one person's links are never handed to the next person on the same device.
const URL_REUSE_MS = 12 * 60_000;
const urlCache = new Map<string, { url: string; at: number }>();
const urlPending = new Map<string, Promise<string | null>>();
export function clearAvatarUrlCache(): void {
  urlCache.clear();
  urlPending.clear();
}

/** A short-lived link to show a photo. Not stored anywhere. Null when the person may not see it (the policy refuses). */
export async function signedAvatarUrl(path: string): Promise<string | null> {
  if (!client) return null;
  const hit = urlCache.get(path);
  if (hit && Date.now() - hit.at < URL_REUSE_MS) return hit.url;
  const waiting = urlPending.get(path);
  if (waiting) return waiting;
  const work = (async () => {
    try {
      const r = await client.storage.from(AVATAR_BUCKET).createSignedUrl(path, AVATAR_SIGNED_URL_SECONDS);
      if (r.error || !r.data) return null;
      urlCache.set(path, { url: r.data.signedUrl, at: Date.now() });
      if (urlCache.size > 200) urlCache.delete(urlCache.keys().next().value as string);
      return r.data.signedUrl;
    } catch {
      return null;
    } finally {
      urlPending.delete(path);
    }
  })();
  urlPending.set(path, work);
  return work;
}

/** The signed-in person's own photo path (null when none). */
export function useMyAvatarPath() {
  const userId = useUserId();
  return useQuery<string | null, AvatarError>({
    queryKey: [...profileKey(userId), 'avatar'] as const,
    enabled: userId !== null && client !== null,
    staleTime: 60_000,
    queryFn: async () => {
      if (!client || !userId) return null;
      const r = await client.from('profiles').select('avatar_path').eq('id', userId).maybeSingle();
      if (r.error) throw new AvatarError(isNetwork(r.error.message) ? 'network' : 'read', avatarFailureMessage(isNetwork(r.error.message) ? 'network' : 'read'));
      return r.data?.avatar_path ?? null;
    },
  });
}

/** The photo paths of the people on a trip, by member id. Active members only may ask; people without a photo are simply absent. A failure just means initials are shown. */
export function useMemberAvatarPaths(tripId: string) {
  const userId = useUserId();
  return useQuery<Map<string, string>, AvatarError>({
    queryKey: ['member-avatars', userId, tripId] as const,
    enabled: userId !== null && client !== null,
    staleTime: 60_000,
    queryFn: async () => {
      const r = await client!.rpc('list_trip_member_avatars', { p_trip_id: tripId });
      if (r.error) throw new AvatarError(isNetwork(r.error.message) ? 'network' : 'read', avatarFailureMessage(isNetwork(r.error.message) ? 'network' : 'read'));
      return new Map((r.data ?? []).map((x) => [x.member_id, x.avatar_path]));
    },
  });
}

export function useAvatarMutations() {
  const userId = useUserId();
  const queryClient = useQueryClient();
  // Everywhere a photo is shown: the profile and navigation (own path) and every trip's member list (other people's views of this photo).
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [...profileKey(userId), 'avatar'] }),
      queryClient.invalidateQueries({ queryKey: profileKey(userId) }),
      queryClient.invalidateQueries({ queryKey: ['member-avatars'] }),
    ]);
  const set = useMutation<string, AvatarError, { jpeg: Uint8Array; uniqueName: string; previousPath: string | null }>({
    mutationFn: (v) => setAvatar(userId!, v.jpeg, v.uniqueName, v.previousPath),
    onSettled: () => refresh(),
  });
  const clear = useMutation<void, AvatarError, { currentPath: string | null }>({
    mutationFn: (v) => clearAvatar(userId!, v.currentPath),
    onSettled: () => refresh(),
  });
  return { set, clear };
}
