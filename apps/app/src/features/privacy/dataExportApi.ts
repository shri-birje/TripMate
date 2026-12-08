import type { QueryClient } from '@tanstack/react-query';
import { Platform, Share } from 'react-native';
import { buildDataExport, type DataExport, type ExportTripInput, type Repayment, type StoredExpense, type Trip } from '@tripmate/core';
import { supabase } from '../../lib/supabase';
import { expensesQueryOptions } from '../trips/expenseQueries';
import type { ExpenseClient } from '../trips/expenseService';
import { repaymentsQueryOptions } from '../trips/repaymentQueries';
import type { RepaymentClient } from '../trips/repaymentService';
import { tripDetailsKey } from '../trips/tripDetailsApi';
import { getTripDetails, type TripDetailsClient } from '../trips/tripDetailsService';
import { tripsKey } from '../trips/tripApi';
import { listTrips, type TripsClient } from '../trips/tripService';

interface Row {
  [k: string]: unknown;
}
type Reply = PromiseLike<{ data: Row[] | null; error: { code?: string; message?: string } | null }>;
interface Reader {
  from(table: string): { select(cols: string): Reply & { eq(col: string, v: string): Reply } };
}

const MISSING = new Set(['PGRST205', '42P01']);

async function readRows(client: Reader, table: string, cols: string, tripId?: string): Promise<Row[]> {
  const base = client.from(table).select(cols);
  const reply = await (tripId ? base.eq('trip_id', tripId) : base);
  if (reply.error) {
    if (reply.error.code && MISSING.has(reply.error.code)) return []; // the table is not installed yet: nothing recorded
    throw new Error(reply.error.message ?? 'read failed');
  }
  return reply.data ?? [];
}

export type ExportOutcome = { ok: true; trips: number } | { ok: false; message: string };

/**
 * Reads everything the person is entitled to (through the same checked paths as the screens) and hands it over as one JSON file.
 * If ANY part cannot be read, no file is produced: an incomplete export is never presented as complete. Nothing is sent anywhere.
 */
export async function runDataExport(queryClient: QueryClient, userId: string, account: { email: string | null; displayName: string; upiId: string | null; preferredCurrency: string; hasProfilePhoto: boolean }): Promise<ExportOutcome> {
  const client = supabase;
  if (!client) return { ok: false, message: "The app isn't connected to its server." };
  try {
    const trips = await queryClient.fetchQuery<Trip[]>({ queryKey: tripsKey(userId), queryFn: () => listTrips(client as unknown as TripsClient), staleTime: 0 });
    const reader = client as unknown as Reader;
    const items: ExportTripInput[] = [];
    for (const trip of trips) {
      const details = await queryClient.fetchQuery({ queryKey: tripDetailsKey(userId, trip.id), queryFn: () => getTripDetails(client as unknown as TripDetailsClient, trip.id), staleTime: 0 });
      const me = details.members.find((m) => m.userId !== null && m.userId === userId);
      if (!me) throw new Error('not a member');
      const expenses = await queryClient.fetchQuery<StoredExpense[]>({ ...expensesQueryOptions(client as unknown as ExpenseClient, userId, trip.id), staleTime: 0 });
      const repayments = await queryClient.fetchQuery<Repayment[]>({ ...repaymentsQueryOptions(client as unknown as RepaymentClient, userId, trip.id), staleTime: 0 });
      // the database returns only MY budget row (nobody else's is readable)
      const budget = await readRows(reader, 'trip_member_budgets', 'amount_minor', trip.id);
      items.push({ trip, me, members: details.members, expenses, repayments, myBudgetMinor: budget[0] ? Number(budget[0].amount_minor) : null });
    }
    const agreements = (await readRows(reader, 'legal_acceptances', 'kind, version, accepted_at')).map((r) => ({ kind: String(r.kind), version: String(r.version), acceptedAt: String(r.accepted_at) }));
    const data: DataExport = buildDataExport({ generatedAt: new Date().toISOString(), account, agreements, trips: items });
    await deliver(JSON.stringify(data, null, 2));
    return { ok: true, trips: items.length };
  } catch {
    return { ok: false, message: 'Your data could not be fully collected, so nothing was downloaded. Check your connection and try again.' };
  }
}

async function deliver(json: string): Promise<void> {
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tripmate-my-data.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
  // phone: the system share sheet (the person chooses where it goes; TripMate sends it nowhere)
  await Share.share({ title: 'My TripMate data', message: json });
}
