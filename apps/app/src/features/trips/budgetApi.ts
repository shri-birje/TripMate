import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { useUserId } from '../auth/AuthProvider';

/**
 * Budgets and the trip's collaboration marker (M8). Reads come straight from tables the database protects (category budgets: every active
 * member; personal budget: only its owner, enforced by row-level security; collaboration marker: every active member). Writes are two
 * database functions. A budget is a planning value and never feeds a balance.
 */
interface PgError {
  code?: string;
  message?: string;
}
type Reply<T> = PromiseLike<{ data: T | null; error: PgError | null }>;
interface ReadQuery<T> extends PromiseLike<{ data: T[] | null; error: PgError | null }> {
  eq(column: string, value: string): ReadQuery<T>;
}
interface BudgetClient {
  rpc(fn: 'set_category_budget' | 'set_my_budget', args: Record<string, unknown>): Reply<unknown>;
  from(table: 'trip_category_budgets'): { select(columns: string): ReadQuery<{ category_id: string; amount_minor: number }> };
  from(table: 'trip_member_budgets'): { select(columns: string): ReadQuery<{ amount_minor: number }> };
  from(table: 'trip_collaboration'): { select(columns: string): ReadQuery<{ trip_id: string }> };
}
const client = supabase as unknown as BudgetClient | null;

export class BudgetError extends Error {
  constructor(
    public readonly kind: 'archived' | 'not_admin' | 'invalid' | 'unavailable' | 'network' | 'setup' | 'unknown',
    message: string,
  ) {
    super(message);
    this.name = 'BudgetError';
  }
}

const MESSAGES = {
  archived: 'This trip is archived. Restore it to change budgets.',
  not_admin: 'Only a trip admin can set a category budget.',
  invalid: 'Enter an amount greater than zero.',
  unavailable: "That trip isn't available to you.",
  network: "Can't reach the server. Check your internet connection and try again.",
  setup: "Budgets aren't set up on the server yet. The database update for M8 still needs to be applied.",
  unknown: 'Something went wrong. Please try again.',
} as const;

function toError(e: PgError): BudgetError {
  const t = e.message ?? '';
  const c = e.code ?? '';
  const kind: keyof typeof MESSAGES =
    t.includes('trip_archived') ? 'archived'
    : t.includes('not_admin') ? 'not_admin'
    : t.includes('invalid_budget') || t.includes('category_not_found') || ['23514', '22003'].includes(c) ? 'invalid'
    : t.includes('trip_not_found') ? 'unavailable'
    : ['PGRST202', '42883', 'PGRST205', '42P01'].includes(c) ? 'setup'
    : /failed to fetch|network request failed|load failed|networkerror/i.test(t) ? 'network'
    : 'unknown';
  return new BudgetError(kind, MESSAGES[kind]);
}

async function read<T>(q: ReadQuery<T>): Promise<T[]> {
  let reply: Awaited<typeof q>;
  try {
    reply = await q;
  } catch (e) {
    throw toError({ message: e instanceof Error ? e.message : '' });
  }
  if (reply.error) throw toError(reply.error);
  return reply.data ?? [];
}

async function write(fn: 'set_category_budget' | 'set_my_budget', args: Record<string, unknown>): Promise<void> {
  let reply: Awaited<ReturnType<BudgetClient['rpc']>>;
  try {
    reply = await client!.rpc(fn, args);
  } catch (e) {
    throw toError({ message: e instanceof Error ? e.message : '' });
  }
  if (reply.error) throw toError(reply.error);
}

const keys = {
  collab: (u: string | null, t: string) => ['trip-collaboration', u, t] as const,
  category: (u: string | null, t: string) => ['category-budgets', u, t] as const,
  mine: (u: string | null, t: string) => ['my-budget', u, t] as const,
};

/**
 * True once the trip has EVER had two people with accounts. The database keeps this permanently, so it also stays true after people leave.
 * While this is loading or failed it is `undefined`: callers must not assume the trip is still owner-managed.
 */
export function useTripCollaborated(tripId: string) {
  const userId = useUserId();
  return useQuery<boolean, BudgetError>({
    queryKey: keys.collab(userId, tripId),
    queryFn: async () => (await read(client!.from('trip_collaboration').select('trip_id').eq('trip_id', tripId))).length > 0,
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
  });
}

/** The planned amount per category (set by admins, visible to every member). */
export function useCategoryBudgets(tripId: string) {
  const userId = useUserId();
  return useQuery<{ categoryId: string; amountMinor: number }[], BudgetError>({
    queryKey: keys.category(userId, tripId),
    queryFn: async () => (await read(client!.from('trip_category_budgets').select('category_id, amount_minor').eq('trip_id', tripId))).map((r) => ({ categoryId: r.category_id, amountMinor: Number(r.amount_minor) })),
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
  });
}

/** MY private budget for the trip (null if none). Nobody else can read it, not even a trip admin. */
export function useMyBudget(tripId: string) {
  const userId = useUserId();
  return useQuery<number | null, BudgetError>({
    queryKey: keys.mine(userId, tripId),
    queryFn: async () => {
      const rows = await read(client!.from('trip_member_budgets').select('amount_minor').eq('trip_id', tripId));
      return rows[0] ? Number(rows[0].amount_minor) : null;
    },
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
  });
}

export function useSetCategoryBudget(tripId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMutation<void, BudgetError, { categoryKey: string; amountMinor: number | null }>({
    mutationFn: (v) => write('set_category_budget', { p_trip_id: tripId, p_category_key: v.categoryKey, p_amount_minor: v.amountMinor }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.category(userId, tripId) }),
  });
}

export function useSetMyBudget(tripId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMutation<void, BudgetError, { amountMinor: number | null }>({
    mutationFn: (v) => write('set_my_budget', { p_trip_id: tripId, p_amount_minor: v.amountMinor }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.mine(userId, tripId) }),
  });
}

/** Refreshes the marker after something that could change it (for example after a person joins). */
export function useRefreshCollaboration(tripId: string) {
  const userId = useUserId();
  const queryClient = useQueryClient();
  return useMemo(() => () => queryClient.invalidateQueries({ queryKey: keys.collab(userId, tripId) }), [queryClient, userId, tripId]);
}
