import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PersonalPackingRow, SharedPackingRow } from '@tripmate/core';
import { supabase } from '../../../lib/supabase';
import { useUserId } from '../../auth/AuthProvider';
import {
  PackingError,
  applyStarterItems,
  deleteItem,
  listPersonalPacking,
  listSharedPacking,
  saveItem,
  setPacked,
  type ApplyResult,
  type PackingClient,
  type PackingScope,
  type SaveItemVars,
} from './packingService';

/** Hooks over packingService. The single cast is the only place the real Supabase client meets the small PackingClient interface. */
const client = supabase as unknown as PackingClient | null;

export const packingKey = (userId: string | null, tripId: string, scope: PackingScope) => ['packing', userId, tripId, scope] as const;
/** Shared with the Plan hub: its summary is refetched whenever packing changes. */
export const planSummaryKey = (tripId: string) => ['plan-summary', tripId] as const;

export function usePackingList<S extends PackingScope>(tripId: string, scope: S) {
  const userId = useUserId();
  return useQuery<(S extends 'personal' ? PersonalPackingRow : SharedPackingRow)[], PackingError>({
    queryKey: packingKey(userId, tripId, scope),
    queryFn: () => (scope === 'personal' ? listPersonalPacking(client!, tripId) : listSharedPacking(client!, tripId)) as Promise<never>,
    enabled: userId !== null && client !== null,
    staleTime: 10_000,
    retry: (count, e) => e.kind === 'network' && count < 1,
  });
}

function useRefresh(tripId: string, scope: PackingScope) {
  const userId = useUserId();
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: packingKey(userId, tripId, scope) }), qc.invalidateQueries({ queryKey: planSummaryKey(tripId) })]);
}

export function useSaveItem(tripId: string, scope: PackingScope) {
  const refresh = useRefresh(tripId, scope);
  return useMutation<unknown, PackingError, SaveItemVars>({ mutationFn: (v) => saveItem(client!, v), onSettled: refresh });
}

export function useDeleteItem(tripId: string, scope: PackingScope) {
  const refresh = useRefresh(tripId, scope);
  return useMutation<boolean, PackingError, { itemId: string }>({ mutationFn: (v) => deleteItem(client!, { tripId, scope, itemId: v.itemId }), onSettled: refresh });
}

/** The packed tick flips at once and is put back if the database refuses. */
export function useSetPacked(tripId: string, scope: PackingScope) {
  const userId = useUserId();
  const qc = useQueryClient();
  const refresh = useRefresh(tripId, scope);
  const key = packingKey(userId, tripId, scope);
  return useMutation<unknown, PackingError, { itemId: string; packed: boolean }, { previous: { id: string; packed: boolean }[] | undefined }>({
    mutationFn: (v) => setPacked(client!, { tripId, scope, itemId: v.itemId, packed: v.packed }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<{ id: string; packed: boolean }[]>(key);
      qc.setQueryData<{ id: string; packed: boolean }[]>(key, (old) => old?.map((i) => (i.id === v.itemId ? { ...i, packed: v.packed } : i)));
      return { previous };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
    },
    onSettled: refresh,
  });
}

export function useApplyStarter(tripId: string, scope: PackingScope) {
  const refresh = useRefresh(tripId, scope);
  return useMutation<ApplyResult, PackingError, { templateKey: Parameters<typeof applyStarterItems>[1]['templateKey']; selectedKeys: string[] }>({
    mutationFn: (v) => applyStarterItems(client!, { tripId, scope, ...v }),
    onSettled: refresh,
  });
}
