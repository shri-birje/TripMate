/**
 * Removes the stored cover photographs of trips that have been deleted. The database deletion has ALREADY committed when this runs; this is a separate
 * step with its own failure handling (docs/TRIP_DELETION_DESIGN.md section 12):
 *
 *   * The database keeps a private list of exactly which files belong to the deleted trip (migration #30, trip_cover_cleanups); only those exact paths
 *     may be removed, only by the person who deleted the trip, only in the trip-covers bucket.
 *   * A record is removed from the list only AFTER Storage no longer has the file (the server checks), so a failed delete is retried next time.
 *   * Removing a file that is already gone is success, so every step can be repeated. If the app is closed or offline right after the deletion, the same
 *     routine runs again when Home opens (see useCoverCleanupSweep), so the files are not abandoned.
 */
export const COVER_BUCKET_NAME = 'trip-covers';
const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/]{1,200}$/i;

export interface CleanupClient {
  rpc(fn: 'list_my_cover_cleanups' | 'complete_cover_cleanup', args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: { message?: string } | null }> } };
}

export interface CleanupOutcome {
  /** Files confirmed gone and their records cleared. */
  done: number;
  /** Files that could not be removed now (offline, refused); they stay listed and are retried. */
  pending: number;
}

/** Removes the given paths (or, when none are given, every path still listed for this person). Never throws. */
export async function runCoverCleanup(client: CleanupClient, paths?: readonly string[]): Promise<CleanupOutcome> {
  let todo: string[] = [];
  try {
    if (paths) {
      todo = [...new Set(paths)];
    } else {
      const r = await client.rpc('list_my_cover_cleanups');
      if (r.error || !Array.isArray(r.data)) return { done: 0, pending: 0 };
      todo = (r.data as { object_path?: unknown }[]).map((x) => x.object_path).filter((p): p is string => typeof p === 'string');
    }
  } catch {
    return { done: 0, pending: 0 };
  }
  let done = 0;
  let pending = 0;
  for (const path of todo.filter((p) => PATH.test(p))) {
    try {
      const removed = await client.storage.from(COVER_BUCKET_NAME).remove([path]);
      if (removed.error) {
        pending += 1;
        continue;
      }
      // the server confirms the file is really gone before it forgets the record
      const ok = await client.rpc('complete_cover_cleanup', { p_path: path });
      const gone = !ok.error && (Array.isArray(ok.data) ? ok.data[0] : ok.data) !== false;
      if (gone) done += 1;
      else pending += 1;
    } catch {
      pending += 1;
    }
  }
  return { done, pending };
}
