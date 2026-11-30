/**
 * Reads the answer of the database function list_trip_members and finds a person in it. Kept apart from the live script so it can be
 * tested without a network. The function returns one row per member with the columns member_id, user_id, display_name, role, status,
 * joined_at, left_at, is_guest. (An earlier version of the script looked for a column called "id" that does not exist, so it never
 * found anyone and wrongly reported an active member as "not an active member".)
 */
export interface MemberRow {
  id: string;
  user_id: string | null;
  role: string;
  status: string;
}

export function normalizeMembers(data: unknown): MemberRow[] {
  if (!Array.isArray(data)) throw new Error(`list_trip_members returned an unexpected shape (${data === null ? 'null' : typeof data}), not a list`);
  return data.map((r, i) => {
    const row = r as Record<string, unknown>;
    const id = row.member_id;
    if (typeof id !== 'string' || typeof row.status !== 'string') {
      throw new Error(`list_trip_members row ${i} has an unexpected shape (columns: ${Object.keys(row).join(', ') || 'none'})`);
    }
    return { id, user_id: typeof row.user_id === 'string' ? row.user_id : null, role: typeof row.role === 'string' ? row.role : '', status: row.status };
  });
}

export type Lookup = { ok: true; member: MemberRow } | { ok: false; reason: 'not_listed' | 'not_active'; status?: string };

/** Finds the member whose login user id is `userId`: distinguishes "not on the trip at all" from "on the trip but not active". */
export function findMember(all: readonly MemberRow[], userId: string): Lookup {
  const mine = all.find((m) => m.user_id === userId);
  if (!mine) return { ok: false, reason: 'not_listed' };
  if (mine.status !== 'active') return { ok: false, reason: 'not_active', status: mine.status };
  return { ok: true, member: mine };
}

/** A plain-language reason, safe to print (no ids, emails or tokens). */
export function describeLookup(who: string, l: Lookup, needAdmin = false): string | null {
  if (!l.ok) {
    return l.reason === 'not_listed'
      ? `${who} is signed in but is not listed on this trip (check the trip id, or that ${who} was added to this trip)`
      : `${who} is on this trip but the membership status is "${l.status}", not active`;
  }
  if (needAdmin && l.member.role !== 'admin') return `${who} is an active member but not an admin of this trip`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
/** What one call of a database function returned: an error, or its answer rows (confirm_repayment answers repayment_id, version, status, changed). */
export interface CallResult {
  error: { message: string } | null;
  data: unknown;
}
const firstRow = (r: CallResult) => (Array.isArray(r.data) ? ((r.data[0] ?? null) as { changed?: boolean; status?: string } | null) : null);

/**
 * Judges two simultaneous confirmations of the same payment by the same person. By design (ADR-066 idempotency) the call that runs second
 * is a safe repeat: success with changed = false and nothing written. Exactly one call must have made the change.
 */
export function judgeDoubleConfirm(x: CallResult, y: CallResult): { oneChanged: boolean; otherHarmless: boolean; changedCount: number } {
  const changed = [x, y].filter((r) => !r.error && firstRow(r)?.changed === true);
  const rest = [x, y].filter((r) => !(!r.error && firstRow(r)?.changed === true));
  const harmless = (r: CallResult) => (r.error ? /version_conflict|repayment_not_pending/.test(r.error.message) : firstRow(r)?.changed === false && firstRow(r)?.status === 'confirmed');
  return { oneChanged: changed.length === 1, otherHarmless: rest.length === 1 && rest.every(harmless), changedCount: changed.length };
}
