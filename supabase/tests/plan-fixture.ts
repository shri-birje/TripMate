import type { PGlite } from '@electric-sql/pglite';
import { TestUsers, newDatabase } from './harness';

/** Shared set-up for the M9 planning tests: two trips, an admin, members, a guest, a removed and a left member, a stranger. */
export interface PlanWorld {
  db: PGlite;
  users: TestUsers;
  asha: string; ravi: string; kim: string; sam: string; lena: string; omar: string;
  trip: string; other: string; archived: string;
  m: { asha: string; ravi: string; kim: string; guest: string; lena: string; omar: string; otherAsha: string; archAsha: string };
}

export async function plan(opts: { rateLimits?: boolean } = {}): Promise<PlanWorld> {
  const db = await newDatabase(opts);
  const users = new TestUsers(db);
  const asha = await users.signUp('asha@example.com', 'Asha Rao');
  const ravi = await users.signUp('ravi@example.com', 'Ravi Kumar');
  const kim = await users.signUp('kim@example.com', 'Kim Lee');
  const sam = await users.signUp('sam@example.com', 'Stranger Sam');
  const lena = await users.signUp('lena@example.com', 'Lena Left');
  const omar = await users.signUp('omar@example.com', 'Omar Removed');
  await users.asUser(asha);
  const mk = async (n: string) => (await db.query<{ id: string }>(`select id from public.create_trip($1, 'Goa', '2026-12-27', '2026-12-30')`, [n])).rows[0]!.id;
  const trip = await mk('Main');
  const other = await mk('Other');
  const archived = await mk('Old');
  await users.asAdmin();
  const mem = async (t: string, u: string | null, name: string, role: string, status = 'active') =>
    (await db.query<{ id: string }>(
      `insert into public.trip_members (trip_id, user_id, display_name, role, status, left_at) values ($1, $2, $3, $4, $5, case when $5 = 'active' then null else now() end) returning id`,
      [t, u, name, role, status])).rows[0]!.id;
  const idOf = async (t: string, u: string) => (await db.query<{ id: string }>(`select id from public.trip_members where trip_id=$1 and user_id=$2`, [t, u])).rows[0]!.id;
  const m = {
    asha: await idOf(trip, asha), otherAsha: await idOf(other, asha), archAsha: await idOf(archived, asha),
    ravi: await mem(trip, ravi, 'Ravi', 'member'), kim: await mem(trip, kim, 'Kim', 'member'),
    guest: await mem(trip, null, 'Guest Gus', 'member'),
    lena: await mem(trip, lena, 'Lena', 'member', 'left'), omar: await mem(trip, omar, 'Omar', 'member', 'removed'),
  };
  await mem(archived, ravi, 'Ravi', 'member');
  await db.query(`update public.trips set status = 'archived' where id = $1`, [archived]);
  return { db, users, asha, ravi, kim, sam, lena, omar, trip, other, archived, m };
}

export async function outcome(p: PromiseLike<unknown>): Promise<string> {
  try { await p; return 'ok'; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

/** The M9 planning functions a signed-in user may run (migrations 20261210200000..20261210235000). Reviewed; added to the allow-lists in the audit tests. */
export const PLAN_CALLABLE_FUNCTIONS = [
  'add_activity', 'update_activity', 'delete_activity', 'set_activity_completed', 'reorder_activities',
  'add_personal_packing_item', 'update_personal_packing_item', 'set_personal_packing_packed', 'delete_personal_packing_item',
  'add_shared_packing_item', 'update_shared_packing_item', 'set_shared_packing_packed', 'delete_shared_packing_item', 'apply_packing_template',
  'add_task', 'update_task', 'set_task_completed', 'delete_task',
  'create_poll', 'cast_vote', 'close_poll', 'get_poll_results', 'list_trip_polls', 'get_trip_plan_summary',
  // migration #27 (private trip covers): the storage policies call the three helpers as the signed-in role; each only answers about the caller
  'set_trip_cover_photo', 'trip_cover_can_read', 'trip_cover_can_write', 'trip_cover_can_upload', 'trip_cover_folder_trip',
  // migration #29 (rate limits, upload quotas): the restrictive storage policy calls this as the signed-in role; it only answers about the caller
  'upload_within_limits',
  // migration #30 (trip deletion): eligibility and deletion check the caller themselves; the clean-up helpers only ever answer about the caller's own records
  'get_trip_deletion_eligibility', 'delete_trip', 'trip_cover_cleanup_allowed', 'list_my_cover_cleanups', 'complete_cover_cleanup',
];
