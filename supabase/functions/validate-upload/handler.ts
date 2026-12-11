/**
 * The validate-upload request handler (Deno-free, so it is unit-tested). Every rule that protects data is here, in order:
 *   1. only POST, only with the shared webhook secret (constant-time comparison), before any work or any privileged call;
 *   2. only the INSERT event on storage.objects, only the two private buckets, only a path shaped exactly like the app's own paths;
 *   3. the file is read; a missing file (already removed, or a repeated event) is a harmless no-op;
 *   4. a valid file is left alone; an invalid one is removed, and the photo pointer is cleared ONLY if it still points at that exact file (so a
 *      delayed or repeated event can never clear, or delete, a newer replacement);
 *   5. any failure to remove the file or to clear the pointer answers 500, so the webhook retries and the answer is never a false "rejected".
 */
import { LIMITS, checkJpeg, type JpegReason } from './jpegCheck.ts';

export interface StorageLike {
  download(bucket: string, name: string): Promise<{ data: Blob | null; error: { message: string; statusCode?: string | number } | null }>;
  remove(bucket: string, names: string[]): Promise<{ error: { message: string } | null }>;
}
export interface PointerStoreLike {
  /** Clears the profile photo pointer when it equals `name`. Returns the number of rows changed. */
  clearAvatarIf(name: string): Promise<{ count: number; error: { message: string } | null }>;
  clearCoverIf(name: string): Promise<{ count: number; error: { message: string } | null }>;
}
export interface HandlerDeps {
  secret: string | undefined;
  /**
   * true (the default): invalid files are removed. false ("observe"): nothing is removed or cleared; a would-be rejection is only logged. Use observe
   * for the first uploads after deployment, to confirm real app uploads pass, before switching to enforce.
   */
  enforce?: boolean;
  storage: StorageLike;
  pointers: PointerStoreLike;
  log: (entry: Record<string, unknown>) => void;
}

const PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/i;

/** Constant-time string comparison (the length check is not secret). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const isNotFound = (e: { message: string; statusCode?: string | number }) => String(e.statusCode ?? '') === '404' || /not.?found|does not exist|no such/i.test(e.message);

export async function handleUpload(req: Request, deps: HandlerDeps): Promise<Response> {
  // 1. the method, then the secret, before anything is read, parsed or touched
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const given = req.headers.get('x-webhook-secret') ?? '';
  if (!deps.secret || deps.secret.length < 16 || !safeEqual(given, deps.secret)) {
    deps.log({ event: 'upload_check_refused', reason: 'secret' });
    return json(401, { error: 'unauthorized' });
  }

  // 2. the event, the bucket and the path: anything else is ignored (200) or refused (400), never acted on
  let body: { type?: string; table?: string; schema?: string; record?: { bucket_id?: string; name?: string } };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'bad_request' });
  }
  if (body.type !== 'INSERT' || body.schema !== 'storage' || body.table !== 'objects') return json(200, { result: 'ignored' });
  const bucket = body.record?.bucket_id;
  const name = body.record?.name;
  if (typeof bucket !== 'string' || typeof name !== 'string' || !(bucket in LIMITS)) return json(200, { result: 'ignored' });
  if (!PATH.test(name)) return json(400, { error: 'bad_path' });

  // 3. read the stored bytes (what is really there, not what the request says)
  const got = await deps.storage.download(bucket, name);
  if (got.error || !got.data) {
    if (got.error && isNotFound(got.error)) return json(200, { result: 'already_gone' }); // removed earlier, or a repeated event
    deps.log({ event: 'upload_check_failed', bucket, stage: 'download' });
    return json(500, { error: 'download_failed' }); // Supabase retries
  }
  const limits = LIMITS[bucket]!;
  if (got.data.size > limits.maxBytes) return reject(deps, bucket, name, 'too_large');
  const verdict = checkJpeg(new Uint8Array(await got.data.arrayBuffer()), limits);
  if (verdict.ok) return json(200, { result: 'ok' });
  return reject(deps, bucket, name, verdict.reason);
}

/** Removes the invalid file and clears the pointer to it, in that order. Any failure answers 500 so the event is retried. */
async function reject(deps: HandlerDeps, bucket: string, name: string, reason: JpegReason): Promise<Response> {
  if (deps.enforce === false) {
    deps.log({ event: 'upload_would_reject', bucket, reason }); // observe mode: nothing is changed
    return json(200, { result: 'observed', reason });
  }
  // the pointer first: while the file still exists a person can never be shown a link to a file that has just been removed; if removing the file then
  // fails, the retry removes it (the pointer is already clear, so the retry changes nothing else)
  const ptr = bucket === 'avatars' ? await deps.pointers.clearAvatarIf(name) : await deps.pointers.clearCoverIf(name);
  if (ptr.error) {
    deps.log({ event: 'upload_check_failed', bucket, stage: 'pointer', reason });
    return json(500, { error: 'pointer_update_failed' });
  }
  const removed = await deps.storage.remove(bucket, [name]);
  if (removed.error) {
    deps.log({ event: 'upload_check_failed', bucket, stage: 'remove', reason });
    return json(500, { error: 'remove_failed' });
  }
  // only now is it a rejection; the log has no user id and no file name
  deps.log({ event: 'upload_rejected', bucket, reason, cleared_pointer: ptr.count > 0 });
  return json(200, { result: 'rejected', reason });
}
