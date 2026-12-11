/**
 * Best-effort removal of leftover photo files in one folder, keeping only the file now in use. A replaced photo normally deletes its predecessor, but a
 * failed delete (offline at that moment) leaves an orphan; the server caps how many files a folder may hold (migration #29), so orphans are swept here after
 * every successful change and a person can never be locked out by old leftovers. Failures are ignored: it is housekeeping, never part of the change.
 */
interface FolderBucket {
  list?: (folder: string, options: { limit: number }) => PromiseLike<{ data: { name: string }[] | null; error: unknown }>;
  remove(paths: string[]): PromiseLike<unknown>;
}

export async function pruneFolder(bucket: FolderBucket | undefined, folder: string, keep: string | null): Promise<void> {
  try {
    if (!bucket?.list) return;
    const listed = await bucket.list(folder, { limit: 25 });
    const stale = (listed.data ?? []).map((o) => `${folder}/${o.name}`).filter((p) => p !== keep);
    if (stale.length > 0) await bucket.remove(stale);
  } catch {
    /* housekeeping only */
  }
}
