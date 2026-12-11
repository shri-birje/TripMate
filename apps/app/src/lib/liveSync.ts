/**
 * Keeping what a person sees current with what other members do (a repayment recorded or confirmed, an expense, a poll vote, a member joining).
 *
 * Decision (ADR-088): the server is always the source of truth and is simply asked again. While a screen is open and focused, its own active live
 * queries are re-read every LIVE_INTERVAL_MS, and also the moment the app returns to the foreground, the connection returns, or the person comes back
 * to the screen. Pull-to-refresh (native) is the manual fallback. Nothing is recalculated from partial events and nothing private is pushed anywhere:
 * the refetch goes through the same row-level-security reads as every other request, so personal packing, private expenses and individual votes
 * stay exactly as private as before. Supabase Realtime was evaluated and deliberately not used; see the ADR.
 */
export const LIVE_INTERVAL_MS = 30_000;

/** The first element of the query keys that hold data other members can change. Every one of these keys carries the signed-in user id, so a switch of account never shares a cache. */
export const LIVE_ROOTS: ReadonlySet<string> = new Set([
  'trips', 'home-pending', 'trip-details', 'expenses', 'expense-balances', 'expense-history',
  'repayments', 'repayment-reversals', 'repayment-events',
  'trip-invites', 'join-requests', 'member-avatars',
  'plan-summary', 'plan-itinerary', 'packing', 'tasks', 'plan-polls',
]);

export function isLiveQueryKey(key: readonly unknown[]): boolean {
  return typeof key[0] === 'string' && LIVE_ROOTS.has(key[0]);
}

/** Runs `run` at most once at a time: a second request while one is running joins the first instead of starting another. */
export function singleFlight<T>(run: () => Promise<T>): () => Promise<T> {
  let inflight: Promise<T> | null = null;
  return () => {
    if (inflight) return inflight;
    const p = run().finally(() => {
      inflight = null;
    });
    inflight = p;
    return p;
  };
}

/** True when any active query ended in an error (used to tell the person a pull-to-refresh did not fully work). */
export function anyActiveError(queries: { isActive(): boolean; state: { status: string; fetchStatus: string } }[]): boolean {
  return queries.some((q) => q.isActive() && q.state.status === 'error' && q.state.fetchStatus === 'idle');
}

/**
 * Which live queries a screen re-reads. A phone keeps the screens below the open one alive, so "every active query" would also re-read Home's
 * per-trip queries while a trip is open. Instead each screen reads only its own:
 *   a trip screen   the queries of that trip (key[2] is the trip id);
 *   Home            only the trip list (the per-trip "waiting for you" reads are refreshed when they go stale, never on a timer).
 */
export function liveScopePredicate(tripId: string | null): (key: readonly unknown[]) => boolean {
  return (key) => isLiveQueryKey(key) && (tripId ? key[2] === tripId : key[0] === 'trips' || key[0] === 'home-pending');
}

/**
 * What a pull-to-refresh on Home re-reads: the trip list and the per-trip figures behind the "waiting for you" summary (trip details, repayments,
 * corrections). Nothing else that happens to be mounted (Insights, other tabs, screens left behind) is touched, so a pull costs about what opening Home costs.
 */
const HOME_ROOTS = new Set(['trips', 'home-pending', 'trip-details', 'repayments', 'repayment-reversals', 'expenses', 'expense-balances', 'my-budget']);
export function homeRefreshPredicate(userId: string | null): (key: readonly unknown[]) => boolean {
  return (key) => typeof key[0] === 'string' && HOME_ROOTS.has(key[0]) && key[1] === userId;
}
