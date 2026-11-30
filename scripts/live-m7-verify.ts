/**
 * OPT-IN live verification for M7 (Checkpoint 6). NOT run by anyone yet.
 *
 * Modes
 *   pagination   READ-ONLY. Reads each table in pages of M7_PAGE rows (default 2) with real requests, and compares the
 *                IDs, exact counts, order and duplicates with one unpaged read of the same rows. Writes nothing.
 *   race <1..5>  WRITES to a fresh, empty test trip. Builds its own starting state, then runs one race case.
 *                Needs M7_LIVE_WRITES=yes AND M7_CONFIRM_TRIP_ID equal to M7_TEST_TRIP_ID.
 *
 * Safety (enforced in code, not only by the trip name):
 *   - Publishable key only. A secret key, a service-role key or a legacy JWT key stops the script before any request.
 *   - The trip must be readable by Test A, created by Test A, named "ZZ Test M7 ...", and EMPTY (no expenses, no
 *     repayments) before a race. A trip that already holds records is refused.
 *   - Test A must be an active admin; Test B and Test C must be active members. Each is matched by its own login user id.
 *   - Every race case needs its own fresh trip. Nothing is shared between cases.
 *   - Passwords and tokens come from environment variables only and are never printed. Error text is printed only when it
 *     comes from a database refusal.
 *   - Every session is an ordinary signed-in client. Nothing uses a service role, a row-level-security bypass or direct table writes.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describeLookup, findMember, judgeDoubleConfirm, normalizeMembers, type MemberRow } from './live-m7-members';

const env = process.env;
const need = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
};

let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  [${detail}]` : ''}`);
};

/** Accepts only a publishable key. Never prints the key. */
function assertPublishable(key: string) {
  if (key.startsWith('sb_secret_')) throw new Error('Refused: a secret key was given');
  if (key.split('.').length === 3) throw new Error('Refused: a JWT-style key was given (legacy anon and service_role keys are not accepted)');
  if (!key.startsWith('sb_publishable_')) throw new Error('Refused: the key must be a publishable key (sb_publishable_...)');
}

interface Session {
  client: SupabaseClient;
  userId: string;
}

/** A separate client with its own session. Calling it twice for one account gives two independent sessions (two "windows"). */
async function signIn(url: string, key: string, emailVar: string, passwordVar: string, who: string): Promise<Session> {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: need(emailVar), password: need(passwordVar) });
  if (error || !data.user) throw new Error(`Sign-in failed for ${who}`); // never names the email or the password
  return { client, userId: data.user.id };
}


/** Everyone listed on the trip, current and former. A failed call is reported as a query failure, never as "not a member". */
async function allMembers(s: Session, tripId: string): Promise<MemberRow[]> {
  const { data, error } = await s.client.rpc('list_trip_members', { p_trip_id: tripId });
  if (error) throw new Error(`Could not read the trip's people (query failed: ${error.message})`);
  return normalizeMembers(data);
}

/** Official nets as a map member id -> paise. */
async function netsOf(s: Session, tripId: string): Promise<Map<string, number>> {
  const { data, error } = await s.client.rpc('trip_member_balances', { p_trip_id: tripId });
  if (error) throw new Error(`trip_member_balances refused: ${error.message}`);
  return new Map((data as { member_id: string; net_minor: number }[]).map((r) => [r.member_id, Number(r.net_minor)]));
}
const sumOf = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

/** Everything a run needs to be sure it is on the right trip with the right people. */
async function prepare() {
  const url = need('M7_SUPABASE_URL');
  const key = need('M7_PUBLISHABLE_KEY');
  assertPublishable(key);
  const tripId = need('M7_TEST_TRIP_ID');
  const a = await signIn(url, key, 'M7_A_EMAIL', 'M7_A_PASSWORD', 'Test A');
  const trip = await a.client.from('trips').select('name, created_by, start_date').eq('id', tripId).maybeSingle();
  if (trip.error || !trip.data) throw new Error('Trip not readable by Test A (check the trip id and membership)');
  const row = trip.data as { name: string; created_by: string; start_date: string };
  if (!/^ZZ Test M7\b/.test(row.name)) throw new Error('Refused: the trip name must start with "ZZ Test M7"');
  if (row.created_by !== a.userId) throw new Error('Refused: Test A did not create this trip');
  // look at ALL members (not only the active ones) so "not listed" and "not active" can be told apart, and check Test A is an admin
  const all = await allMembers(a, tripId);
  const lookA = findMember(all, a.userId);
  const whyA = describeLookup('Test A', lookA, true);
  if (whyA || !lookA.ok) throw new Error(whyA ?? 'Test A is not an active member of the trip');
  const memberA = lookA.member.id;
  // Fixture expenses use the trip's OWN start date, so no run depends on today's date or time zone (the database requires an expense date inside the trip).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.start_date))) throw new Error("Could not read the trip's start date");
  return { url, key, tripId, a, memberA, all, spentOn: String(row.start_date) };
}

// ---------------------------------------------------------------------------------------------------------------------
async function pagination() {
  const p = await prepare();
  const PAGE = Number(env.M7_PAGE ?? 2);
  if (!(PAGE === 2 || PAGE === 3)) throw new Error('M7_PAGE must be 2 or 3 for this check');
  console.log(`Read-only pagination check. Page size ${PAGE} (the production page size is not changed; this is a test-only setting).\n`);

  const tables: { table: string; select: string; order: [string, boolean][]; extra?: [string, string] }[] = [
    { table: 'expenses', select: 'id, amount_minor, spent_on', order: [['spent_on', false], ['created_at', false], ['id', false]] },
    { table: 'expense_payers', select: 'expense_id, trip_member_id, paid_minor', order: [['expense_id', true], ['trip_member_id', true]] },
    { table: 'expense_splits', select: 'expense_id, trip_member_id, share_minor', order: [['expense_id', true], ['trip_member_id', true]] },
    { table: 'repayments', select: 'id, status', order: [['created_at', false], ['id', false]] },
    { table: 'repayment_reversals', select: 'id, status', order: [['requested_at', false], ['id', false]] },
    { table: 'repayment_events', select: 'id, action', order: [['id', true]] },
  ];
  for (const t of tables) {
    const build = () => {
      let q = p.a.client.from(t.table).select(t.select, { count: 'exact' }).eq('trip_id', p.tripId);
      for (const [col, asc] of t.order) q = q.order(col, { ascending: asc });
      return q;
    };
    // paged: one real request per page, until the rows gathered reach the exact total
    const paged: string[] = [];
    let total: number | null = null;
    let requests = 0;
    for (let from = 0; ; from += PAGE) {
      const { data, error, count } = await build().range(from, from + PAGE - 1);
      requests += 1;
      if (error) throw new Error(`${t.table}: the page starting at ${from} was refused`);
      if (total === null) total = count ?? -1;
      const rows = (data ?? []) as unknown as Record<string, unknown>[];
      paged.push(...rows.map((r) => JSON.stringify(r)));
      if (rows.length === 0 || paged.length >= total || requests > 100000) break;
    }
    // unpaged: one request for comparison only (the trip is small, so this fits in one response)
    const { data: all, error: allErr, count: allCount } = await build().range(0, 999);
    if (allErr) throw new Error(`${t.table}: the unpaged comparison was refused`);
    const unpaged = ((all ?? []) as unknown as Record<string, unknown>[]).map((r) => JSON.stringify(r));

    check(`${t.table}: paged rows (${paged.length}) equal the server's exact count (${total})`, total !== null && paged.length === total && total === allCount, `${paged.length} / ${total} / ${allCount}`);
    check(`${t.table}: no duplicate rows across pages`, new Set(paged).size === paged.length);
    check(`${t.table}: same rows in the same order as one unpaged read`, JSON.stringify(paged) === JSON.stringify(unpaged));
    // A table is only verified when it really spans several pages. Fewer rows = NOT VERIFIED (counted as a failure, so the run
    // cannot pass without the multi-page evidence). Add a few more small records to the test trip and run again.
    if ((total ?? 0) > PAGE) check(`${t.table}: genuinely multi-page (${requests} requests of ${PAGE} rows)`, requests > 1);
    else check(`${t.table}: NOT VERIFIED. Only ${total ?? 0} row(s) in the trip, so no multi-page evidence (need more than ${PAGE})`, false);
  }
  check('official balances sum to zero', sumOf(await netsOf(p.a, p.tripId)) === 0);
  console.log(`\n${failures === 0 ? 'Pagination checks passed.' : `${failures} check(s) failed.`} No records were written.`);
}

// ---------------------------------------------------------------------------------------------------------------------
/** Refuses to start a race on a trip that already has records: every case must begin from a known, empty trip. */
async function assertEmpty(p: Awaited<ReturnType<typeof prepare>>) {
  const e = await p.a.client.from('expenses').select('id', { count: 'exact', head: true }).eq('trip_id', p.tripId);
  const r = await p.a.client.from('repayments').select('id', { count: 'exact', head: true }).eq('trip_id', p.tripId);
  if ((e.count ?? 0) > 0 || (r.count ?? 0) > 0) throw new Error('Refused: this trip already has expenses or repayments. Use a NEW empty trip for each race case.');
}

/**
 * The common starting state for every race case: Test A paid ₹1,200 for a dinner shared equally by A, B and C (₹400 each).
 * Official nets: A +₹800.00, B −₹400.00, C −₹400.00.
 */
async function startingState(p: Awaited<ReturnType<typeof prepare>>, b: Session, c: Session) {
  const lookB = findMember(p.all, b.userId);
  const lookC = findMember(p.all, c.userId);
  const whyBC = describeLookup('Test B', lookB) ?? describeLookup('Test C', lookC);
  if (whyBC || !lookB.ok || !lookC.ok) throw new Error(whyBC ?? 'Test B and Test C must be active members of this trip');
  const memberB = lookB.member.id;
  const memberC = lookC.member.id;
  const ids = { A: p.memberA, B: memberB, C: memberC };
  const expenseId = crypto.randomUUID();
  const created = await p.a.client.rpc('create_expense', {
    p_trip_id: p.tripId, p_expense_id: expenseId, p_title: 'ZZ race dinner', p_amount_minor: 120000, p_spent_on: p.spentOn,
    p_category_key: 'food', p_notes: null, p_split_method: 'equal', p_participants: [ids.A, ids.B, ids.C],
    p_payers: [{ member_id: ids.A, paid_minor: 120000 }], p_split_inputs: null,
  });
  if (created.error) throw new Error(`setup: create_expense refused: ${created.error.message}`);
  return { ids, expenseId };
}

async function race(caseNo: string) {
  if (env.M7_LIVE_WRITES !== 'yes') throw new Error('Race cases WRITE to the test trip. Set M7_LIVE_WRITES=yes to allow it.');
  if (env.M7_CONFIRM_TRIP_ID !== env.M7_TEST_TRIP_ID) throw new Error('Refused: M7_CONFIRM_TRIP_ID must equal M7_TEST_TRIP_ID');
  const p = await prepare();
  await assertEmpty(p);
  const b = await signIn(p.url, p.key, 'M7_B_EMAIL', 'M7_B_PASSWORD', 'Test B');
  const c = await signIn(p.url, p.key, 'M7_C_EMAIL', 'M7_C_PASSWORD', 'Test C');
  const { ids } = await startingState(p, b, c);
  const start = await netsOf(p.a, p.tripId);
  check('start: nets are A +800.00, B −400.00, C −400.00 (sum zero)', start.get(ids.A) === 80000 && start.get(ids.B) === -40000 && start.get(ids.C) === -40000 && sumOf(start) === 0, JSON.stringify([...start]));

  const newId = () => crypto.randomUUID();
  const record = (s: Session, from: string, to: string, amount: number) =>
    s.client.rpc('create_repayment', { p_trip_id: p.tripId, p_repayment_id: newId(), p_from_member_id: from, p_to_member_id: to, p_amount_minor: amount, p_method: 'cash', p_note: null });
  const idOfRecord = (r: { data: unknown }) => (r.data as { repayment_id: string }[])[0]!.repayment_id;
  const versionOf = async (id: string) => ((await p.a.client.from('repayments').select('version').eq('id', id).maybeSingle()).data as { version: number }).version;
  const statusOf = async (id: string) => ((await p.a.client.from('repayments').select('status').eq('id', id).maybeSingle()).data as { status: string }).status;

  if (caseNo === '1') {
    // Two windows of Test B (eligible sender, one account, two sessions) record ₹400 each to Test A at the same moment.
    const b2 = await signIn(p.url, p.key, 'M7_B_EMAIL', 'M7_B_PASSWORD', 'Test B (second window)');
    const [x, y] = await Promise.all([record(b, ids.B, ids.A, 40000), record(b2, ids.B, ids.A, 40000)]);
    const accepted = [x, y].filter((r) => !r.error).length;
    check('1: exactly one of two simultaneous ₹400 payments against a ₹400 debt is accepted', accepted === 1, `accepted ${accepted}`);
    check('1: the other is refused for capacity (no crash, no duplicate)', [x, y].some((r) => r.error && /repayment_exceeds_outstanding/.test(r.error.message)));
    const after = await netsOf(p.a, p.tripId);
    check('1: a pending payment changed no official balance; sum zero', [...start].every(([k, v]) => after.get(k) === v) && sumOf(after) === 0);
    check('1: exactly one payment row exists', ((await p.a.client.from('repayments').select('id').eq('trip_id', p.tripId)).data ?? []).length === 1);
  } else if (caseNo === '2') {
    // Test B records ₹400 to A beforehand. Two windows of Test A (the eligible receiver) confirm it at the same moment.
    const id = idOfRecord(await record(b, ids.B, ids.A, 40000));
    const a2 = await signIn(p.url, p.key, 'M7_A_EMAIL', 'M7_A_PASSWORD', 'Test A (second window)');
    const v = await versionOf(id);
    const [x, y] = await Promise.all([
      p.a.client.rpc('confirm_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: v }),
      a2.client.rpc('confirm_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: v }),
    ]);
    // Both windows are the SAME person, so the window that runs second is a safe repeat of the same confirmation: the database (by design,
    // ADR-066 idempotency) answers it with success and changed = false, and writes nothing. What must be true is that exactly ONE call
    // actually made the change (changed = true), the other either changed nothing or was refused with a state or version message, and
    // the stored row and history show a single confirmation.
    const verdict = judgeDoubleConfirm(x, y);
    check('2: exactly one call made the change (changed = true)', verdict.oneChanged, `changed by ${verdict.changedCount}`);
    check('2: the other call changed nothing: a safe repeat (changed = false) or a state or version refusal', verdict.otherHarmless);
    const stored = (await p.a.client.from('repayments').select('status, version, decided_by, decided_at').eq('id', id).maybeSingle()).data as { status: string; version: number; decided_by: string | null; decided_at: string | null } | null;
    check('2: the stored payment is confirmed once: version 2, decided by Test A, with a decision time', !!stored && stored.status === 'confirmed' && stored.version === 2 && stored.decided_by === ids.A && !!stored.decided_at, JSON.stringify(stored));
    const evs = ((await p.a.client.from('repayment_events').select('action, actor_member_id, represented_member_id').eq('repayment_id', id)).data ?? []) as { action: string; actor_member_id: string; represented_member_id: string }[];
    const confirms = evs.filter((e) => e.action === 'repayment.confirm');
    check('2: history has exactly one create and one confirm event (no duplicate), the confirm by Test A for the receiver', evs.filter((e) => e.action === 'repayment.create').length === 1 && confirms.length === 1 && confirms[0]!.actor_member_id === ids.A && confirms[0]!.represented_member_id === ids.A, JSON.stringify(evs.map((e) => e.action)));
    const after = await netsOf(p.a, p.tripId);
    check('2: the effect applied once: B 0.00, A +400.00, C −400.00; sum zero', after.get(ids.B) === 0 && after.get(ids.A) === 40000 && after.get(ids.C) === -40000 && sumOf(after) === 0, JSON.stringify([...after]));
  } else if (caseNo === '3') {
    // Test C (the sender) records ₹400 to A beforehand. Test A (receiver) confirms while Test C (sender) cancels, at the same moment.
    const id = idOfRecord(await record(c, ids.C, ids.A, 40000));
    const v = await versionOf(id);
    const [x, y] = await Promise.all([
      p.a.client.rpc('confirm_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: v }),
      c.client.rpc('cancel_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: v }),
    ]);
    const winners = [x, y].filter((r) => !r.error).length;
    check('3: exactly one terminal transition wins', winners === 1, `winners ${winners}`);
    const status = await statusOf(id);
    check('3: the stored status is the winner\'s (confirmed or cancelled, never pending)', (x.error === null && status === 'confirmed') || (y.error === null && status === 'cancelled'), status);
    const after = await netsOf(p.a, p.tripId);
    const expectC = status === 'confirmed' ? 0 : -40000; // a confirmed ₹400 from C clears C's debt; a cancelled one changes nothing
    check('3: the ledger matches the stored state; sum zero', after.get(ids.C) === expectC && sumOf(after) === 0, `C ${after.get(ids.C)}, status ${status}`);
  } else if (caseNo === '4') {
    // Race 4 (capacity-changing edit). Starting state: A paid 1,200 shared A, B, C (B owes 400); B has a PENDING ₹400 payment to A.
    // Concurrently: Test A edits the expense to EXCLUDE B from the split, and Test A confirms the pending payment.
    //   Order 1 (edit wins):    the confirmation is refused (B owes nothing); the payment stays pending.
    //                           Final: A +600.00, B 0.00, C −600.00.
    //   Order 2 (confirm wins): the confirmation applies (B still owes 400 then); the later edit follows the existing ledger rules
    //                           (accepted, so B is shown as owed the ₹400 that now has no expense behind it).
    //                           Final: A +200.00, B +400.00, C −600.00.
    // Either way the payment is applied at most once, the stored status matches what happened, and the nets sum to zero.
    const id = idOfRecord(await record(b, ids.B, ids.A, 40000));
    const exp = (await p.a.client.from('expenses').select('id, version, spent_on').eq('trip_id', p.tripId).limit(1).maybeSingle()).data as { id: string; version: number; spent_on: string };
    const v = await versionOf(id);
    const [e, x] = await Promise.all([
      p.a.client.rpc('update_expense', {
        p_trip_id: p.tripId, p_expense_id: exp.id, p_expected_version: exp.version, p_title: 'ZZ race dinner', p_amount_minor: 120000, p_spent_on: exp.spent_on,
        p_category_key: 'food', p_notes: null, p_split_method: 'equal', p_participants: [ids.A, ids.C], p_payers: [{ member_id: ids.A, paid_minor: 120000 }], p_split_inputs: null,
      }),
      p.a.client.rpc('confirm_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: v }),
    ]);
    const status = await statusOf(id);
    const after = await netsOf(p.a, p.tripId);
    const editFirst = !!x.error; // the confirmation was refused, so the edit must have taken effect first
    check("4: the edit is accepted in both orders (it is a permitted change)", !e.error, String((e.error as { message?: string } | null)?.message ?? ""));
    if (editFirst) {
      check('4 (edit first): the confirmation is refused for capacity, and the payment stays pending', /repayment_exceeds_outstanding/.test(x.error?.message ?? '') && status === 'pending', `${x.error?.message ?? 'no error'} / ${status}`);
      check('4 (edit first): final nets A +600.00, B 0.00, C −600.00; sum zero', after.get(ids.A) === 60000 && after.get(ids.B) === 0 && after.get(ids.C) === -60000 && sumOf(after) === 0, JSON.stringify([...after]));
    } else {
      check('4 (confirm first): the confirmation is accepted and the payment is confirmed exactly once', !x.error && status === 'confirmed', `status ${status}`);
      check('4 (confirm first): final nets A +200.00, B +400.00, C −600.00; sum zero', after.get(ids.A) === 20000 && after.get(ids.B) === 40000 && after.get(ids.C) === -60000 && sumOf(after) === 0, JSON.stringify([...after]));
    }
    const events = (await p.a.client.from('repayment_events').select('action').eq('repayment_id', id)).data ?? [];
    const confirmEvents = events.filter((ev: { action: string }) => ev.action === 'repayment.confirm').length;
    check('4: history holds exactly the operations that committed (one confirm event if confirmed, none if not)', confirmEvents === (status === 'confirmed' ? 1 : 0), `${confirmEvents} confirm event(s)`);
  } else if (caseNo === '5') {
    // Test B records ₹400 to A, Test A confirms, Test A asks for a correction. Two windows of Test B (the counterparty) answer it at once.
    const id = idOfRecord(await record(b, ids.B, ids.A, 40000));
    const cf = await p.a.client.rpc('confirm_repayment', { p_trip_id: p.tripId, p_repayment_id: id, p_expected_version: await versionOf(id) });
    if (cf.error) throw new Error(`setup: confirm refused: ${cf.error.message}`);
    const rid = newId();
    const rq = await p.a.client.rpc('request_reversal', { p_trip_id: p.tripId, p_reversal_id: rid, p_repayment_id: id, p_reason: 'ZZ race correction', p_requested_for: null });
    if (rq.error) throw new Error(`setup: request_reversal refused: ${rq.error.message}`);
    const rv = ((await p.a.client.from('repayment_reversals').select('version').eq('id', rid).maybeSingle()).data as { version: number }).version;
    const b2 = await signIn(p.url, p.key, 'M7_B_EMAIL', 'M7_B_PASSWORD', 'Test B (second window)');
    const [x, y] = await Promise.all([
      b.client.rpc('respond_reversal', { p_trip_id: p.tripId, p_reversal_id: rid, p_expected_version: rv, p_decision: 'acknowledge', p_note: null }),
      b2.client.rpc('respond_reversal', { p_trip_id: p.tripId, p_reversal_id: rid, p_expected_version: rv, p_decision: 'decline', p_note: null }),
    ]);
    const answered = [x, y].filter((r) => !r.error).length;
    check('5: exactly one answer is recorded', answered === 1, `answered ${answered}`);
    const after = await netsOf(p.a, p.tripId);
    const acknowledged = x.error === null;
    const want = acknowledged ? { A: 80000, B: -40000, C: -40000 } : { A: 40000, B: 0, C: -40000 };
    check(`5: balances match the winner (${acknowledged ? 'acknowledged: original effect removed again' : 'declined: payment still counts'})`, after.get(ids.A) === want.A && after.get(ids.B) === want.B && after.get(ids.C) === want.C, JSON.stringify([...after]));
    check('5: sum zero', sumOf(after) === 0);
  } else {
    throw new Error('race case must be 1, 2, 3, 4 or 5');
  }
  console.log(`\n${failures === 0 ? `Race ${caseNo} passed.` : `Race ${caseNo}: ${failures} check(s) failed.`} Only this fresh trip was written to.`);
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'pagination') await pagination();
  else if (mode === 'race') await race(process.argv[3] ?? '');
  else throw new Error('Usage: live-m7-verify.ts pagination | race <1|2|3|4|5>');
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`Stopped: ${e instanceof Error ? e.message : 'unknown error'}`);
  process.exitCode = 2;
});
