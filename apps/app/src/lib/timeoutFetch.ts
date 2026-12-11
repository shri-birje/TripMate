/**
 * A `fetch` that gives up. Without it a request on a poor connection can wait for ever and the screen shows a spinner for ever. After the limit the
 * request is aborted and surfaces as an ordinary network failure, which every screen already words ("Can't reach the server..."), so nothing else changes.
 * Normal calls get 30 seconds; Storage transfers (photo uploads and downloads) get 120. A caller's own abort signal still works.
 */
export const REQUEST_TIMEOUT_MS = 30_000;
export const STORAGE_TIMEOUT_MS = 120_000;

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function withRequestTimeout(base: FetchFn, defaults: { normalMs?: number; storageMs?: number } = {}): FetchFn {
  const normal = defaults.normalMs ?? REQUEST_TIMEOUT_MS;
  const storage = defaults.storageMs ?? STORAGE_TIMEOUT_MS;
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const ms = url.includes('/storage/v1/') ? storage : normal;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const outer = init?.signal;
    const onAbort = () => controller.abort();
    if (outer) {
      if (outer.aborted) controller.abort();
      else outer.addEventListener('abort', onAbort, { once: true });
    }
    return base(input, { ...init, signal: controller.signal }).finally(() => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onAbort);
    });
  };
}
