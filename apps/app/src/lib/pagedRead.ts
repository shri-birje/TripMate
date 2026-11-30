/**
 * Complete, paged reads of one table (shared by the expense and repayment services).
 *
 * Supabase caps one response (1,000 rows by default), so a list that can grow past that must be read in pages. A page read is only trusted
 * when it can PROVE it is complete:
 *  - every request asks for the exact total (`count: 'exact'`) and that total must be the same on every page (if it moves, something was
 *    added or removed meanwhile, so the read starts again);
 *  - paging stops only when the rows collected equal that total, never because a page "looked short" (a server that caps a response below the
 *    page size cannot make the read stop early; paging follows the rows actually returned);
 *  - a row seen twice (the data shifted under the pages) or an empty page before the total is reached starts the read again;
 *  - a failed page fails the whole read: rows from earlier pages are never returned as if they were the full list;
 *  - a reply without a usable total fails the read, because completeness cannot be proven.
 * The query MUST use a unique, stable ORDER so pages never overlap or leave gaps.
 *
 * Honest limit: pages are separate requests, so this is detection, not a single database snapshot. A change that keeps the total the same
 * (for example one row replaced by another between two pages) may not be noticed by these checks.
 */
export const PAGE_SIZE = 1000;

/** Raised inside a paged read when the data moved while the pages were being read; the whole read is simply started again. */
export class MovedWhileReading extends Error {}

export interface PagedReply<T> {
  data: T[] | null;
  error: unknown;
  count?: number | null;
}

/** How a service turns the three kinds of failure into its own typed error (each service keeps its own fixed sentences). */
export interface PagedErrors {
  /** The database answered with an error. */
  fromReply(error: unknown): Error;
  /** The request itself threw (a dropped connection). */
  fromThrown(thrown: unknown): Error;
  /** The answer cannot be proven complete. */
  unknown(): Error;
}

export async function readAllPages<T>(page: (from: number, to: number) => PromiseLike<PagedReply<T>>, keyOf: (row: T) => string, errors: PagedErrors): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let total: number | null = null;
  for (;;) {
    let reply: PagedReply<T>;
    try {
      reply = await page(rows.length, rows.length + PAGE_SIZE - 1);
    } catch (e) {
      throw errors.fromThrown(e);
    }
    if (reply.error) throw errors.fromReply(reply.error);
    const count = reply.count;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw errors.unknown(); // cannot prove completeness
    if (total === null) total = count;
    else if (count !== total) throw new MovedWhileReading();
    const data = reply.data ?? [];
    for (const row of data) {
      const key = keyOf(row);
      if (seen.has(key)) throw new MovedWhileReading();
      seen.add(key);
      rows.push(row);
    }
    if (rows.length === total) return rows;
    if (rows.length > total || data.length === 0) throw new MovedWhileReading();
  }
}

/** Runs a paged read up to `attempts` times, starting again whenever the data moved underneath it; then gives up with the service's own error. */
export async function rereadWhenMoved<T>(attempts: number, work: () => Promise<T>, giveUp: () => Error): Promise<T> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof MovedWhileReading)) throw e;
    }
  }
  throw giveUp(); // never a partial list
}
