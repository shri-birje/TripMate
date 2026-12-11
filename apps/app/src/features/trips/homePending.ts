/** Which trips have something waiting for an answer (pending repayments, open corrections): the one small read behind Home's "waiting for you" count. */
const PENDING_ROW_LIMIT = 1000;

export interface PendingClient {
  from(table: 'repayments' | 'repayment_reversals'): {
    select(columns: string): {
      eq(column: string, value: string): { limit(n: number): PromiseLike<{ data: { trip_id: string }[] | null; error: unknown }> };
      in(column: string, values: string[]): { limit(n: number): PromiseLike<{ data: { trip_id: string }[] | null; error: unknown }> };
    };
  };
}
/** The ids of the trips that have a pending repayment or an open correction. Throws when either read fails or may be cut off. */
export async function readTripsWithPendingItems(client: PendingClient): Promise<Set<string>> {
  const [rep, rev] = await Promise.all([
    client.from('repayments').select('trip_id').eq('status', 'pending').limit(PENDING_ROW_LIMIT),
    client.from('repayment_reversals').select('trip_id').in('status', ['requested', 'override_proposed']).limit(PENDING_ROW_LIMIT),
  ]);
  if (rep.error || rev.error || !rep.data || !rev.data) throw new Error('pending read failed');
  if (rep.data.length >= PENDING_ROW_LIMIT || rev.data.length >= PENDING_ROW_LIMIT) throw new Error('pending read may be incomplete'); // never count from a cut-off list
  return new Set([...rep.data, ...rev.data].map((r) => r.trip_id));
}
