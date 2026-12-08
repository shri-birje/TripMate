/**
 * OPT-IN live verification of the M8 owner-attestation races. NOT run by anyone yet, and never run against live Supabase by the assistant.
 *
 * Modes
 *   preflight            READ-ONLY. Checks the key, signs ALL THREE accounts in (they must be three different accounts), and validates the
 *                        trip's starting state. Writes nothing.
 *   race <case>          WRITES to ONE fresh disposable trip, and the result is IRREVERSIBLE (the trip becomes collaborative for good).
 *                        Cases: attest_join | attest_claim | undo_join. Each case needs its OWN new trip.
 *                        Needs M8_LIVE_WRITES=yes AND M8_CONFIRM_TRIP_ID equal to M8_TEST_TRIP_ID.
 *
 * What a race does: Test A (the owner) is signed in twice (two independent clients). The two competing calls are started in the same tick.
 *   attest_join   A attests guest G -> A 400.00          versus  A approves Test B's join request
 *   attest_claim  A attests guest G -> A 400.00          versus  A approves Test C's request to claim guest G
 *   undo_join     A undoes an earlier attestation        versus  A approves Test B's join request
 * Either order is legitimate. The result is judged by live-m8-judge.ts (unit-tested locally) from evidence read back afterwards: every
 * stored row, balance, member, audit event and the marker must match ONE of the two orders exactly.
 *
 * Evidence rules: every read checks its error; every answer is shape-validated; a failed or malformed read STOPS the script (exit 2) and is
 * never treated as "no rows". An absent record is accepted only as a valid, empty list.
 *
 * Safety (enforced in code):
 *   - Publishable key only (a secret key, a service-role key or a legacy JWT key stops the script before any request).
 *   - The trip must be named "ZZ Test M8 ...", created by Test A, active, EMPTY, with Test A as its ONLY member, and not yet collaborative.
 *   - Writes need M8_LIVE_WRITES=yes and a matching M8_CONFIRM_TRIP_ID. Only that one trip is written to. Nothing touches any other trip.
 *   - Passwords come from environment variables only (the runbook reads them with hidden prompts) and are never printed.
 *   - Ordinary signed-in clients only: no service role, no row-level-security bypass, no direct table writes.
 *   - No cleanup of any kind is performed. The trip is left for you to archive or delete by hand.
 *   - The overlap of the two calls cannot be forced from a client. Which order happened is reported. Repeat on further fresh trips to see both.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  FIXTURE,
  assertDistinctAccounts,
  judgeRace,
  orderOf,
  parseBalances,
  parseEvents,
  parseMembers,
  parseRepayments,
  parseReversals,
  rowsOf,
  validateStart,
  attestAnswer,
  type Check,
  type RaceKind,
  type Reply,
} from './live-m8-judge';

const env = process.env;
const need = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
};

function assertPublishable(key: string) {
  if (key.startsWith('sb_secret_')) throw new Error('Refused: a secret key was given');
  if (key.split('.').length === 3) throw new Error('Refused: a JWT-style key was given (legacy anon and service_role keys are not accepted)');
  if (!key.startsWith('sb_publishable_')) throw new Error('Refused: the key must be a publishable key (sb_publishable_...)');
}

interface Session {
  client: SupabaseClient;
  userId: string;
}
async function signIn(url: string, key: string, who: 'A' | 'B' | 'C'): Promise<Session> {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: need(`M8_${who}_EMAIL`), password: need(`M8_${who}_PASSWORD`) });
  if (error || !data.user) throw new Error(`Sign-in failed for Test ${who}`); // never names the email or the password
  return { client, userId: data.user.id };
}

const asReply = (r: { error: { message: string } | null; data: unknown }): Reply => ({ error: r.error ? { message: r.error.message } : null, data: r.data });
/** One call, answered strictly: an error becomes a thrown, labelled failure (used for setup and for evidence reads). */
const strict = async (label: string, r: PromiseLike<{ error: { message: string } | null; data: unknown }>): Promise<Reply> => {
  const x = asReply(await r);
  if (x.error) throw new Error(`${label} failed: ${x.error.message}`);
  return x;
};
const read = async (label: string, r: PromiseLike<{ error: { message: string } | null; data: unknown }>): Promise<Reply> => strict(`read ${label}`, r);

const members = async (s: Session, trip: string) => parseMembers(await read('list_trip_members', s.client.rpc('list_trip_members', { p_trip_id: trip })));
const balances = async (s: Session, trip: string) => parseBalances(await read('trip_member_balances', s.client.rpc('trip_member_balances', { p_trip_id: trip })));
const count = async (s: Session, table: string, trip: string): Promise<number> => {
  const { count: n, error } = await s.client.from(table).select('id', { count: 'exact', head: true }).eq('trip_id', trip);
  if (error) throw new Error(`Could not count ${table} (${error.message})`);
  if (typeof n !== 'number') throw new Error(`Could not count ${table} (no count returned)`);
  return n;
};
const markerRows = async (s: Session, trip: string): Promise<number> =>
  rowsOf('trip_collaboration', await read('trip_collaboration', s.client.from('trip_collaboration').select('trip_id').eq('trip_id', trip))).length;

async function prepare(who: ('B' | 'C')[]) {
  const url = need('M8_SUPABASE_URL');
  const key = need('M8_PUBLISHABLE_KEY');
  assertPublishable(key);
  const trip = need('M8_TEST_TRIP_ID');
  const a = await signIn(url, key, 'A');
  const others: Partial<Record<'B' | 'C', Session>> = {};
  for (const w of who) others[w] = await signIn(url, key, w);
  if (who.length === 2) assertDistinctAccounts({ A: a.userId, B: others.B!.userId, C: others.C!.userId });
  else for (const w of who) if (others[w]!.userId === a.userId) throw new Error(`Refused: Test ${w} must be a different account from Test A`);
  const t = await a.client.from('trips').select('name, created_by, status, start_date').eq('id', trip).maybeSingle();
  if (t.error) throw new Error(`Trip read failed: ${t.error.message}`);
  if (!t.data) throw new Error('Trip not readable by Test A (check the trip id and membership)');
  const row = t.data as { name: string; created_by: string; status: string; start_date: string };
  const all = await members(a, trip);
  const reason = validateStart({
    name: row.name,
    createdByTestA: row.created_by === a.userId,
    archived: row.status === 'archived',
    members: all.map((m) => ({ userId: m.userId, status: m.status, role: m.role })),
    expenseCount: await count(a, 'expenses', trip),
    repaymentCount: await count(a, 'repayments', trip),
    markerRows: await markerRows(a, trip),
  });
  if (reason) throw new Error(`Refused: ${reason}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.start_date))) throw new Error("Could not read the trip's start date");
  return { url, key, trip, a, others, spentOn: String(row.start_date) };
}

async function preflight() {
  const p = await prepare(['B', 'C']);
  console.log('PASS  preflight: publishable key, three DIFFERENT accounts signed in, and the trip is a fresh owner-only "ZZ Test M8" trip.');
  console.log(`Nothing was written. Trip id ends ...${p.trip.slice(-6)}.`);
}

async function race(kind: RaceKind) {
  if (env.M8_LIVE_WRITES !== 'yes') throw new Error('Race cases WRITE to the test trip and are irreversible. Set M8_LIVE_WRITES=yes to allow it.');
  if (env.M8_CONFIRM_TRIP_ID !== env.M8_TEST_TRIP_ID) throw new Error('Refused: M8_CONFIRM_TRIP_ID must equal M8_TEST_TRIP_ID');
  const joinerKey = kind === 'attest_claim' ? 'C' : 'B';
  // all three accounts are signed in and compared, even though only A and the joiner act, so a reused account is caught before any write
  const p = await prepare(['B', 'C']);
  const joiner = p.others[joinerKey]!;
  const a1 = p.a; // the attesting / undoing window
  const a2 = await signIn(p.url, p.key, 'A'); // a second, independent window of the same owner, which approves the request
  if (a2.userId !== a1.userId) throw new Error('Refused: the second window is not the same account as Test A');
  const rpc = (s: Session, fn: string, args: Record<string, unknown>) => s.client.rpc(fn, args);

  // ---- setup (still owner-managed; nothing irreversible yet). Every answer is shape-checked.
  const mine = (await members(a1, p.trip)).find((m) => m.userId === a1.userId && m.status === 'active' && m.role === 'admin');
  if (!mine) throw new Error('Test A is not an active admin of the trip');
  const A = mine.id;
  const guestRows = rowsOf('add_guest_member', await strict('add_guest_member', rpc(a1, 'add_guest_member', { p_trip_id: p.trip, p_display_name: 'ZZ Guest G' })));
  if (guestRows.length !== 1 || typeof guestRows[0]!.member_id !== 'string') throw new Error('add_guest_member answered an unexpected shape');
  const G = guestRows[0]!.member_id as string;
  await strict('create_expense', rpc(a1, 'create_expense', {
    p_trip_id: p.trip, p_expense_id: crypto.randomUUID(), p_title: 'ZZ race dinner', p_amount_minor: FIXTURE.expensePaise, p_spent_on: p.spentOn, p_category_key: 'food',
    p_notes: null, p_split_method: 'equal', p_participants: [A, G], p_payers: [{ member_id: A, paid_minor: FIXTURE.expensePaise }], p_split_inputs: null,
  }));
  const start = await balances(a1, p.trip);
  const sNet = (m: string) => start.find((b) => b.memberId === m)?.netMinor;
  const startOk = start.length === 2 && sNet(A) === FIXTURE.startA && sNet(G) === FIXTURE.startG && start.reduce((s, b) => s + b.netMinor, 0) === 0;
  console.log(`${startOk ? 'PASS' : 'FAIL'}  start: exactly two members, A +600.00, G -600.00 (sum zero)`);
  if (!startOk) throw new Error('Starting balances are not as expected; stopping before the race');

  const repaymentId = crypto.randomUUID();
  const reversalId = crypto.randomUUID();
  const attestArgs = { p_trip_id: p.trip, p_repayment_id: repaymentId, p_from_member_id: G, p_to_member_id: A, p_amount_minor: FIXTURE.attestedPaise, p_method: 'cash', p_note: null };
  if (kind === 'undo_join') {
    const pre = attestAnswer(asReply(await rpc(a1, 'create_attested_repayment', attestArgs)), repaymentId);
    if (!pre.ok) throw new Error(`setup: the attestation before the race was refused (${pre.refusal})`);
  }

  const inviteRows = rowsOf('create_invite', await strict('create_invite', rpc(a1, 'create_invite', { p_trip_id: p.trip, p_claim_member_id: kind === 'attest_claim' ? G : null, p_expires_in_hours: 24 })));
  if (inviteRows.length !== 1 || typeof inviteRows[0]!.token !== 'string') throw new Error('create_invite answered an unexpected shape');
  const askedRows = rowsOf('request_to_join', await strict('request_to_join', rpc(joiner, 'request_to_join', { p_token: inviteRows[0]!.token as string })));
  if (askedRows.length !== 1 || askedRows[0]!.outcome !== 'requested' || typeof askedRows[0]!.request_id !== 'string' || askedRows[0]!.trip_id !== p.trip) {
    throw new Error(`setup: request_to_join answered an unexpected result (${String(askedRows[0]?.outcome)})`);
  }
  const requestId = askedRows[0]!.request_id as string;

  // ---- the race: both calls start in the same tick from two independent sessions
  const ownerCall = () => (kind === 'undo_join'
    ? rpc(a1, 'reverse_attested_repayment', { p_trip_id: p.trip, p_repayment_id: repaymentId, p_reversal_id: reversalId, p_reason: 'ZZ race undo' })
    : rpc(a1, 'create_attested_repayment', attestArgs));
  const joinCall = () => rpc(a2, 'decide_join_request', { p_trip_id: p.trip, p_request_id: requestId, p_approve: true });
  const [ownerRes, joinRes] = await Promise.all([ownerCall(), joinCall()]);

  // ---- observe (every read checked; a failed read stops here and is NEVER treated as "no rows"), then judge
  const evidence = {
    kind,
    ids: { A, G, userA: a1.userId, userB: p.others.B!.userId, userC: p.others.C!.userId, repaymentId, reversalId, requestId },
    owner: asReply(ownerRes),
    join: asReply(joinRes),
    members: await members(a1, p.trip),
    balances: await balances(a1, p.trip),
    repayments: parseRepayments(await read('repayments', a1.client.from('repayments').select('id, from_member_id, to_member_id, amount_minor, status, created_by, decided_by, version, confirmation_basis').eq('trip_id', p.trip))),
    reversals: parseReversals(await read('repayment_reversals', a1.client.from('repayment_reversals').select('id, repayment_id, status, requested_by, requested_for, decided_by, version, owner_applied').eq('trip_id', p.trip))),
    events: parseEvents(await read('repayment_events', a1.client.from('repayment_events').select('id, repayment_id, reversal_id, action, actor_member_id, represented_member_id, reason').eq('trip_id', p.trip).order('id', { ascending: true }))),
    markerRows: await markerRows(a1, p.trip),
  };
  const checks: Check[] = judgeRace(evidence);
  let failures = 0;
  for (const c of checks) {
    if (!c.ok) failures += 1;
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${!c.ok && c.detail ? `  [${c.detail}]` : ''}`);
  }
  let order = 'UNEXPECTED';
  try {
    const o = orderOf(kind, evidence.owner, repaymentId, reversalId);
    order = o === 'owner_first' ? 'the owner action committed first' : o === 'join_first' ? 'the join/claim committed first (owner action refused)' : 'UNEXPECTED';
  } catch {
    order = 'UNEXPECTED';
  }
  console.log(`\nOrder observed: ${order}.`);
  console.log(`${failures === 0 ? `Race ${kind} passed.` : `Race ${kind}: ${failures} check(s) failed.`} Only this fresh trip was written to, and it is now permanently collaborative. Nothing was cleaned up.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'preflight') await preflight();
  else if (mode === 'race') {
    const c = process.argv[3];
    if (c !== 'attest_join' && c !== 'attest_claim' && c !== 'undo_join') throw new Error('Usage: live-m8-attestation.ts preflight | race <attest_join|attest_claim|undo_join>');
    await race(c);
  } else throw new Error('Usage: live-m8-attestation.ts preflight | race <attest_join|attest_claim|undo_join>');
}
main().catch((e) => {
  console.error(`Stopped: ${e instanceof Error ? e.message : 'unknown error'}. If this appeared AFTER the race started, the trip may be permanently collaborative; do not reuse it.`);
  process.exitCode = 2;
});
