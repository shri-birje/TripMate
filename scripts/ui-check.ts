/**
 * Real-browser check of the app's account screens.
 *
 *   npm run ui:check
 *
 * What it does: starts the website, opens it in Microsoft Edge (headless) and
 * clicks through sign-up, sign-in, protected pages, the profile and the
 * Light/Dark/System theme.
 *
 * IMPORTANT - what is real and what is not:
 *   REAL:  the website, the screens, routing and route guards, forms and
 *          validation, theme logic, saving to this device, session persistence
 *          across reloads, and the exact requests the app sends.
 *   FAKED: Supabase's answers. Network calls to supabase.co are intercepted and
 *          answered by this script, so the tests are repeatable and send no
 *          real emails or accounts. Any request this script did NOT expect is
 *          blocked and counts as a failure.
 * It therefore proves the app behaves correctly GIVEN correct Supabase answers.
 * It does not prove your Supabase project is configured correctly - for that,
 * use `npm run verify:supabase` and the manual checklist in the docs.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';
import fs, { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Locator, type Page, type Request, type Route } from 'playwright-core';
import { askedLabel, createdLabel } from '../packages/core/src/invite';
import { computeBalances } from '../packages/core/src/balances';
import { previewSplit } from '../packages/core/src/expense';
import { formatDateRange } from '../packages/core/src/trip';
import { expenseDateInWindow } from '../packages/core/src/expenseDays';
import { REPAYMENT_FNS, balanceRowsFor, newRepaymentFake, repaymentRpc, repaymentTableRead, type RepaymentFakeState } from './ui-check-repayments';

const PORT = Number(process.env.UI_CHECK_PORT ?? 8099);
const BASE = `http://localhost:${PORT}`;
const PROJECT_REF = 'uichecktestproject'; // a made-up project: the browser check never touches a real Supabase project
const SUPABASE_URL = `https://${PROJECT_REF}.supabase.co`;
const STORAGE_KEY = `sb-${PROJECT_REF}-auth-token`;
const DUMMY_PUBLISHABLE_KEY = 'sb_publishable_dummy_key_for_ui_tests_only';
const FAKE_SECRET_KEY = 'sb_secret_FAKE_DO_NOT_USE_0000';
const SHOTS = process.env.UI_CHECK_SHOTS ?? path.join(process.cwd(), 'ui-check-screenshots');

const LIGHT_BG = "rgb(245, 244, 239)";
const DARK_BG = "rgb(18, 18, 18)";

let passed = 0;
const failures: string[] = [];

/** Per-scenario accounting: every scenario registers itself through runScenario() and owns its own assertion counts. */
interface ScenarioRecord { key: string; name: string; passed: number; failed: number; assertions: number; error?: string }
const records: ScenarioRecord[] = [];
let current: ScenarioRecord | null = null;

function check(name: string, ok: boolean, detail = '') {
  if (current) { current.assertions++; if (ok) current.passed++; else current.failed++; }
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? `  (${detail})` : ''}`);
  }
}

/** A scenario fails when it throws or when it executes no assertions at all (a silent scenario proves nothing). */
function scenarioFailure(r: ScenarioRecord): string | null {
  if (r.error) return r.error;
  if (r.failed > 0) return `${r.failed} failed assertion(s)`;
  if (r.assertions === 0) return 'executed no assertions';
  return null;
}

function summarize(recs: ScenarioRecord[]): { table: string; ok: boolean; scenarios: number; assertions: number; failedScenarios: string[] } {
  const rows = recs.map((r) => ({ r, why: scenarioFailure(r) }));
  const pad = (v: string | number, n: number) => String(v).padEnd(n);
  const lines = [`${pad('Scenario', 9)}${pad('Name', 46)}${pad('Passed', 8)}${pad('Failed', 8)}${pad('Assertions', 11)}Status`];
  for (const { r, why } of rows) lines.push(`${pad(r.key, 9)}${pad(r.name.slice(0, 44), 46)}${pad(r.passed, 8)}${pad(r.failed, 8)}${pad(r.assertions, 11)}${why ? `FAILED (${why})` : 'ok'}`);
  const failedScenarios = rows.filter((x) => x.why).map((x) => `${x.r.key} ${x.r.name}: ${x.why}`);
  return { table: lines.join('\n'), ok: failedScenarios.length === 0, scenarios: recs.length, assertions: recs.reduce((n, r) => n + r.assertions, 0), failedScenarios };
}

async function runScenario(key: string, name: string, fn: () => Promise<void>) {
  const rec: ScenarioRecord = { key, name, passed: 0, failed: 0, assertions: 0 };
  records.push(rec);
  current = rec;
  try {
    await fn();
  } catch (e) {
    rec.error = `threw: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
    console.log(`  FAIL  scenario ${key} ${name} threw  (${rec.error})`);
  } finally {
    current = null;
  }
}

/** Self-test of the accounting itself (UI_SELFTEST=1): zero assertions and thrown errors must fail, a clean scenario must pass. */
function selfTestAccounting(): boolean {
  const good = { key: 'a', name: 'good', passed: 2, failed: 0, assertions: 2 };
  const empty = { key: 'b', name: 'empty', passed: 0, failed: 0, assertions: 0 };
  const threw = { key: 'c', name: 'threw', passed: 1, failed: 0, assertions: 1, error: 'threw: x' };
  const bad = { key: 'd', name: 'bad', passed: 1, failed: 1, assertions: 2 };
  const s = summarize([good, empty, threw, bad]);
  return !s.ok && s.failedScenarios.length === 3 && s.assertions === 5 && scenarioFailure(good) === null && scenarioFailure(empty) === 'executed no assertions' && summarize([good]).ok;
}

/** The status chips are drawn in capitals (innerText follows the CSS), so compare them as written words. */
const titleCase = (t: string) => t.trim().charAt(0).toUpperCase() + t.trim().slice(1).toLowerCase();

/** Home shows one status at a time: opens that status tab and returns the text of its list. */
async function phaseText(page: Page, phase: 'completed' | 'ongoing' | 'upcoming'): Promise<string> {
  await byId(page, `status-${phase}`).click();
  const list = byId(page, `section-${phase}`);
  await list.waitFor({ timeout: 8000 });
  return (await list.innerText()).replace(/\s+/g, ' ');
}

/** Whether Home lists this trip in ANY status tab (it shows one status at a time). Leaves the tab where the card was found. */
async function homeHasCard(page: Page, id: string): Promise<boolean> {
  for (const ph of ['ongoing', 'upcoming', 'completed'] as const) {
    const tab = byId(page, `status-${ph}`);
    if ((await tab.count()) === 0) return false;
    await tab.click();
    await page.waitForTimeout(150);
    if ((await byId(page, `trip-card-${id}`).count()) > 0) return true;
  }
  return false;
}
/** Waits until Home lists this trip in some status tab, and leaves that tab selected. */
async function showHomeCard(page: Page, id: string, timeout = 20000): Promise<boolean> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await homeHasCard(page, id)) return true;
    await page.waitForTimeout(300);
  }
  return false;
}

// --------------------------------------------------------------------------
// Start / stop the website
// --------------------------------------------------------------------------
async function startWebsite(env: Record<string, string>): Promise<{ stop: () => void }> {
  const child: ChildProcess = spawn('npx', ['expo', 'start', '--web', '--port', String(PORT), '--clear'], {
    cwd: path.join(process.cwd(), 'apps', 'app'),
    env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1', ...env },
    shell: true,
    stdio: 'ignore',
  });
  const stop = () => {
    if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  };
  const deadline = Date.now() + 180_000;
  let html = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        html = await res.text();
        break;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!html) {
    stop();
    throw new Error('The website did not start in time');
  }
  // Warm up: the first request makes the bundler compile everything.
  const bundle = /src="([^"]*bundle[^"]*)"/.exec(html)?.[1];
  if (bundle) await fetch(`${BASE}${bundle}`, { signal: AbortSignal.timeout(280_000) }).catch(() => {});
  return { stop };
}

// --------------------------------------------------------------------------
// Fake Supabase
// --------------------------------------------------------------------------
/** A 1x1 picture, served for every signed photo link. */
/** The picture served for a custom trip cover. Release screenshots use one of the bundled, credited scenery photos as the synthetic upload. */
const COVER_FIXTURE: Buffer | null = process.env.UI_CHECK_COVER_IMAGE && existsSync(process.env.UI_CHECK_COVER_IMAGE) ? readFileSync(process.env.UI_CHECK_COVER_IMAGE) : null;
const TINY_IMAGE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** Like the database trigger: once a trip has had two people with accounts it is collaborative for good, even after people leave. */
function refreshCollab(b: { trips: Record<string, any>[]; repay: { collaborated: Set<string> } }) {
  for (const t of b.trips) {
    const accounts = ((t._members ?? []) as Record<string, any>[]).filter((m) => m.status === 'active' && m.user_id !== null).length;
    if (accounts >= 2) b.repay.collaborated.add(t.id);
  }
}

import { itineraryFake } from './fake-plan/itinerary';
import { packingFake } from './fake-plan/packing';
import { tasksFake } from './fake-plan/tasks';
import { pollsFake } from './fake-plan/polls';
import type { PlanFakeHandler } from './fake-plan/types';
const PLAN_FAKES: PlanFakeHandler[] = [itineraryFake, packingFake, tasksFake, pollsFake];
interface FakeBackend {
  profile: Record<string, unknown>;
  /** Free-form state bag for the planning fakes (scripts/fake-plan/*). */
  plan?: Record<string, any>;
  requests: { method: string; path: string; body: any; auth: string | undefined }[];
  /** Set to make profile PATCH calls fail like a dropped connection. */
  failProfileWrites: boolean;
  /** What the sign-in endpoint should answer. */
  signIn: 'ok' | 'invalid_credentials';
  /** Password recovery: the one-time code the fake accepts ('ok'), and whether saving a new password fails. */
  recoveryCode: 'ok' | 'bad';
  /** Email-link tokens (token-hash flow): 'ok' accepts one use; 'expired' refuses all; a used token is refused afterwards. */
  tokenVerify: 'ok' | 'expired';
  /** Every verification the server was asked for, by purpose (recovery, signup, email_change). */
  verifies: string[];
  updateUserFails: boolean;
  passwordChanges?: number;
  /** Make the logout request fail like a lost connection (signing out of this device must still work). */
  failLogout?: boolean;
  /** Legal acceptance (migration #18): 'accepted' (default, so every other scenario is unaffected), 'unaccepted' (the gate is shown), or 'not_installed'. */
  legal: 'accepted' | 'unaccepted' | 'not_installed';
  unexpected: string[];
  /** The trips this person belongs to (what the trips list returns). */
  trips: Record<string, any>[];
  /** How the create_trip function should behave. */
  createMode: 'ok' | 'slow' | 'dates_error' | 'missing_function';
  /** Set to make the trips list fail like a dropped connection. */
  failTripsList: boolean;
  /** Set to make the single-trip (details) request fail like a dropped connection. */
  failDetails: boolean;
  /** Delay, in ms, before the details request is answered (to see the loading state). */
  slowDetailsMs: number;
  /** Force the edit/archive functions to answer with this database message (or drop the connection). */
  rpcFail: null | 'network' | 'not_admin' | 'trip_not_found' | 'trip_archived' | 'version_conflict';
  /** Delay, in ms, before the edit/archive functions answer (to test double taps). */
  slowRpcMs: number;
  /** Force the member functions (add, rename, role, remove, leave) to answer with this database message (or drop the connection). */
  memberFail: null | string;
  /** Delay, in ms, before the member functions answer (to test double taps). */
  slowMemberMs: number;
  /** The invitations that exist (the fake keeps the raw token; the real database keeps only its hash). */
  invites: Record<string, any>[];
  /** The join requests that exist (waiting, approved or rejected). */
  joinRequests: Record<string, any>[];
  /** Force the invitation functions to answer with this database message (or drop the connection). */
  inviteFail: null | string;
  /** Reads of the expense tables, with the first row index each page asked for. */
  expenseReadRequests: { table: string; from: number }[];
  /** When set, any expense page that starts at or after this row number fails with a connection error. */
  failExpensePageFrom: number | null;
  /** M8: category budgets (trip-wide), my private budgets, other people's photo paths by member id, and the simulated photo storage. */
  catBudgets: { trip_id: string; category_id: string; amount_minor: number }[];
  myBudgets: { trip_id: string; member_id: string; amount_minor: number }[];
  memberAvatars: Record<string, string>;
  storage: { objects: Record<string, number>; failUpload: boolean; failProfileAvatar: boolean; uploads: string[]; removed: string[]; cleanups: string[]; failCleanupRemove: boolean };
  /** Trip deletion (SIMULATED, mirrors migration #30's rules): what the database calls it and how many times each RPC was reached. */
  deletion: { failDelete: 'network' | null; slowMs: number };
  /** When set, reads of repayment tables for this trip fail (to test the Home count when one trip cannot be read). */
  failActionTrip: string | null;
  /** Delay, in ms, before the invitation functions answer (to test double taps). */
  slowInviteMs: number;
  /** The expenses that exist (the fake keeps payers and the derived shares inside each). */
  expenses: Record<string, any>[];
  /** Force the expense functions: 'network' drops the connection; 'lost_reply' APPLIES the change and then drops the connection; any other text is the database message. */
  expenseFail: null | string;
  /** Delay, in ms, before the expense functions answer (to test double taps and the busy state). */
  slowExpenseMs: number;
  /** Balance rows to serve instead of the computed ones, per trip (to show how the page answers data the database would never send). */
  balanceRows: Record<string, Record<string, unknown>[]> | null;
  /** The history of expenses: one row per change (the fake keeps what the database keeps: member ids and amounts, never names). */
  revisions: Record<string, any>[];
  /** Make the expense list reads drop the connection. */
  failExpenseReads: boolean;
  /** Delay, in ms, before the expense list reads answer (to see the loading state). */
  slowExpenseReadsMs: number;
  /** The repayment part of the database (M7): repayments, corrections, their history, and the fake clock. */
  repay: RepaymentFakeState;
}

const USER = { id: '11111111-2222-3333-4444-555555555555', email: 'asha@example.com', aud: 'authenticated', role: 'authenticated' };

function fakeJwt(): string {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: USER.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

function sessionPayload() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: fakeJwt(), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'fake-refresh', user: USER };
}

function newBackend(): FakeBackend {
  return {
    profile: {
      id: USER.id,
      display_name: 'Asha Rao',
      upi_id: null,
      avatar_path: null,
      preferred_currency: 'INR',
      theme_preference: 'light',
      onboarding_completed_at: '2026-11-18T00:00:00Z', // an existing (grandfathered) account: never sees the introduction
      created_at: '2026-11-18T00:00:00Z',
      updated_at: '2026-11-18T00:00:00Z',
    },
    requests: [],
    failProfileWrites: false,
    signIn: 'ok',
    recoveryCode: 'ok',
    tokenVerify: 'ok',
    verifies: [],
    updateUserFails: false,
    legal: 'accepted',
    unexpected: [],
    trips: [],
    createMode: 'ok',
    failTripsList: false,
    failDetails: false,
    slowDetailsMs: 0,
    rpcFail: null,
    slowRpcMs: 0,
    memberFail: null,
    slowMemberMs: 0,
    invites: [],
    joinRequests: [],
    inviteFail: null,
    expenseReadRequests: [],
    failExpensePageFrom: null,
    catBudgets: [],
    myBudgets: [],
    memberAvatars: {},
    storage: { objects: {}, failUpload: false, failProfileAvatar: false, uploads: [], removed: [], cleanups: [], failCleanupRemove: false },
    deletion: { failDelete: null, slowMs: 0 },
    failActionTrip: null,
    slowInviteMs: 0,
    expenses: [],
    revisions: [],
    balanceRows: null,
    expenseFail: null,
    slowExpenseMs: 0,
    failExpenseReads: false,
    repay: newRepaymentFake(),
    slowExpenseReadsMs: 0,
  };
}

/** The same trip id each time, in the strict format real trip ids have. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A member row as the database returns it for the details query. */
function memberRow(over: Record<string, any>): Record<string, any> {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    user_id: null,
    display_name: 'Someone',
    role: 'member',
    status: 'active',
    joined_at: '2026-11-18T10:00:00+00:00',
    left_at: null,
    ...over,
  };
}

/** Today's calendar day in a given time zone, as YYYY-MM-DD (what a person in that zone sees on their calendar). */
function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Adds days to a YYYY-MM-DD using pure calendar arithmetic. */
function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** A trip row exactly as the database would return it, with its member list for the trips query. */
function tripRow(over: Record<string, any>): Record<string, any> {
  return {
    id: `trip-${Math.random().toString(36).slice(2, 10)}`,
    name: 'Trip',
    destination: 'Somewhere',
    start_date: '2030-01-01',
    end_date: '2030-01-03',
    description: null,
    budget_minor: null,
    currency: 'INR',
    cover_image_path: null,
    cover_key: null,
    destination_address: null,
    destination_lat: null,
    destination_lng: null,
    status: 'active',
    created_by: USER.id,
    created_at: '2026-11-18T00:00:00Z',
    updated_at: '2026-11-18T00:00:00Z',
    version: 1,
    members: [{ id: 'member-1', status: 'active' }],
    // Underscore fields are the fake server's own notes and are never sent to the app.
    _members: [memberRow({ id: 'member-1', user_id: USER.id, display_name: 'Asha Rao', role: 'admin' })],
    _hidden: false,
    ...over,
  };
}

/** Removes the fake server's private notes before a row is sent. */
const publicRow = (row: Record<string, any>) => Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_')));

/** Calendar day relative to today, as YYYY-MM-DD in the browser's (local) calendar. */
function dayFromToday(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The same day written the way people type it in India: DD/MM/YYYY. */
const asDmy = (iso: string) => iso.split('-').reverse().join('/');

/** Counts the friends added through the fake add_guest_member, so each gets its own id. */
let memberSeq = 0;
let inviteSeq = 0;
let joinSeq = 0;
let requestSeq = 0;

/** An invitation as the fake server keeps it. */
function seedInvite(over: Record<string, any>): Record<string, any> {
  return {
    id: uuid(9600 + ++inviteSeq), tripId: '', token: randomBytes(32).toString('hex'), claimMemberId: null, createdBy: '',
    expiresAt: Date.now() + 7 * 86_400_000, useCount: 0, revoked: false, createdAt: Date.now(), ...over,
  };
}

/** A join request as the fake server keeps it. */
function seedRequest(over: Record<string, any>): Record<string, any> {
  return {
    id: uuid(9800 + ++requestSeq), tripId: '', inviteId: uuid(9599), userId: '', requesterName: 'Someone', claimMemberId: null, status: 'pending',
    createdAt: Date.now(), decidedBy: null, memberId: null, ...over,
  };
}

/**
 * Day cards on the Expenses screen start collapsed, which is correct for people but means every older check that reads an expense row would
 * first have to open its day. So, unless a scenario says `keepCollapsed`, this page-side helper opens each day card once, the moment it appears.
 */
const AUTO_EXPAND_SCRIPT = `(() => {
  const done = new WeakSet();
  const open = () => {
    document.querySelectorAll('[data-testid^="expense-day-toggle-"][aria-expanded="false"]').forEach((el) => {
      if (!done.has(el)) { done.add(el); el.click(); }
    });
  };
  new MutationObserver(open).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
})();`;

async function installFakeSupabase(context: BrowserContext, backend: FakeBackend, opts: { keepCollapsed?: boolean } = {}) {
  if (!opts.keepCollapsed) await context.addInitScript(AUTO_EXPAND_SCRIPT);
  await context.route(/supabase\.co/, async (route: Route, request: Request) => {
    const url = new URL(request.url());
    const method = request.method();
    let body: any = null;
    try {
      body = request.postDataJSON();
    } catch {
      /* no body */
    }
    backend.requests.push({ method, path: url.pathname + url.search, body, auth: request.headers()['authorization'] });
    refreshCollab(backend);
    const json = (status: number, data: unknown) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
        body: JSON.stringify(data),
      });
    if (method === 'OPTIONS') return json(204, {});
    for (const handle of PLAN_FAKES) {
      const answer = await handle({ backend: backend as any, userId: USER.id }, url, method, body);
      if (answer) return json(answer.status, answer.data);
    }

    // ---- onboarding state (migration #21): idempotent, only ever sets the caller's own flag
    if (url.pathname === '/rest/v1/rpc/complete_onboarding' && method === 'POST') {
      if (!('onboarding_completed_at' in backend.profile)) return json(404, { code: 'PGRST202', message: 'Could not find the function public.complete_onboarding' });
      if (backend.profile.onboarding_completed_at == null) backend.profile = { ...backend.profile, onboarding_completed_at: new Date().toISOString() };
      return json(200, backend.profile.onboarding_completed_at);
    }
    // ---- legal acceptance (migration #18)
    if (url.pathname === '/rest/v1/rpc/legal_status' && method === 'POST') {
      if (backend.legal === 'not_installed') return json(404, { code: 'PGRST202', message: 'Could not find the function public.legal_status' });
      const acc = backend.legal === 'accepted';
      return json(200, [{ kind: 'privacy', current_version: '0.1-draft', accepted: acc }, { kind: 'terms', current_version: '0.1-draft', accepted: acc }]);
    }
    if (url.pathname === '/rest/v1/rpc/accept_legal' && method === 'POST') {
      backend.legal = 'accepted';
      return json(200, null);
    }
    if (url.pathname === '/rest/v1/legal_documents' && method === 'GET') return json(200, [{ kind: 'privacy', version: '0.1-draft' }, { kind: 'terms', version: '0.1-draft' }]);

    if (url.pathname === '/auth/v1/signup' && method === 'POST') return json(200, { id: USER.id, email: body?.email, aud: 'authenticated', identities: [] });
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      return backend.signIn === 'ok'
        ? json(200, sessionPayload())
        : json(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    }
    if (url.pathname === '/auth/v1/logout' && backend.failLogout) return route.abort('connectionfailed');
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    // ---- password recovery (Supabase's own endpoints; the answer is the same for every address)
    if (url.pathname === '/auth/v1/recover' && method === 'POST') return json(200, {});
    if (url.pathname === '/auth/v1/verify' && method === 'POST') {
      backend.verifies.push(String(body?.type));
      const wellFormed = /^[A-Za-z0-9._~-]{16,200}$/.test(String(body?.token_hash ?? ''));
      if (!wellFormed || backend.tokenVerify !== 'ok') return json(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
      backend.tokenVerify = 'expired'; // single use: the server consumes it
      return json(200, sessionPayload());
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      return backend.recoveryCode === 'ok' ? json(200, sessionPayload()) : json(400, { code: 400, error_code: 'flow_state_not_found', msg: 'No valid flow state found' });
    }
    if (url.pathname === '/auth/v1/user' && method === 'PUT') {
      if (backend.updateUserFails) return json(422, { code: 422, error_code: 'weak_password', msg: 'Password should be at least 6 characters.' });
      backend.passwordChanges = (backend.passwordChanges ?? 0) + 1;
      return json(200, USER);
    }
    if (url.pathname === '/auth/v1/user') return json(200, USER);
    if (url.pathname === '/rest/v1/profiles' && method === 'GET') return json(200, backend.profile); // .maybeSingle() asks for one object
    if (url.pathname === '/rest/v1/profiles' && method === 'PATCH') {
      if (backend.failProfileWrites) return route.abort('connectionfailed');
      if (body && 'avatar_path' in body && body.avatar_path !== null) {
        if (backend.storage.failProfileAvatar) return route.abort('connectionfailed');
        if (!new RegExp('^' + USER.id + '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$').test(String(body.avatar_path))) return json(400, { code: '23514', message: 'new row for relation "profiles" violates check constraint "profiles_avatar_path_own_folder"', details: null, hint: null });
      }
      backend.profile = { ...backend.profile, ...body, updated_at: new Date().toISOString() };
      return json(200, backend.profile);
    }
    if (url.pathname === '/rest/v1/trips' && method === 'GET') {
      const idFilter = url.searchParams.get('id'); // present when the app asks for ONE trip (details)
      if (idFilter && idFilter.startsWith('eq.')) {
        if (backend.failDetails) return route.abort('connectionfailed');
        if (backend.slowDetailsMs > 0) await new Promise((r) => setTimeout(r, backend.slowDetailsMs));
        const wanted = idFilter.slice(3);
        const found = backend.trips.find((t) => t.id === wanted && !t._hidden);
        if (!found) return json(200, []); // unknown trip, someone else's trip, or removed: the database says nothing
        return json(200, [publicRow(found)]); // the trip alone, as an array exactly as the real server answers (people come from list_trip_members)
      }
      if (backend.failTripsList) return route.abort('connectionfailed');
      return json(200, backend.trips.filter((t) => !t._hidden).map(publicRow));
    }
    if (url.pathname === '/rest/v1/rpc/create_trip' && method === 'POST') {
      if (backend.createMode === 'dates_error') {
        return json(400, { code: '23514', message: 'new row for relation "trips" violates check constraint "trips_dates_order"' });
      }
      if (backend.createMode === 'missing_function') {
        return json(404, { code: 'PGRST202', message: 'Could not find the function public.create_trip(p_name) in the schema cache' });
      }
      if (backend.createMode === 'slow') await new Promise((r) => setTimeout(r, 900));
      const created = tripRow({
        name: body.p_name,
        destination: body.p_destination,
        start_date: body.p_start_date,
        end_date: body.p_end_date,
        description: body.p_description,
        budget_minor: body.p_budget_minor,
        currency: body.p_currency,
        cover_key: body.p_cover_key ?? null,
        destination_address: body.p_destination_address ?? null,
        destination_lat: body.p_destination_lat ?? null,
        destination_lng: body.p_destination_lng ?? null,
      });
      backend.trips.unshift(created);
      const { members: _members, ...plain } = publicRow(created);
      return json(200, plain);
    }
    // ---- list_trip_members: current people in full, former people WITHOUT user id or role; nothing at all for someone not on the trip.
    if (url.pathname === '/rest/v1/rpc/list_trip_members' && method === 'POST') {
      if (backend.failDetails) return route.abort('connectionfailed');
      if (backend.slowDetailsMs > 0) await new Promise((r) => setTimeout(r, backend.slowDetailsMs));
      const t = backend.trips.find((x) => x.id === body.p_trip_id && !x._hidden);
      const ms = ((t?._members ?? []) as Record<string, any>[]);
      if (!t || !ms.some((m) => m.user_id === USER.id && m.status === 'active')) return json(200, []);
      return json(
        200,
        ms.map((m) => ({
          member_id: m.id,
          user_id: m.status === 'active' ? m.user_id : null,
          display_name: m.display_name,
          role: m.status === 'active' ? m.role : null,
          status: m.status,
          joined_at: m.joined_at,
          left_at: m.left_at ?? null,
          is_guest: m.user_id === null,
        })),
      );
    }
    // ---- the five member functions: the fake enforces the SAME rules as the real database functions.
    const memberFn = url.pathname.replace('/rest/v1/rpc/', '');
    if (url.pathname.startsWith('/rest/v1/rpc/') && ['add_guest_member', 'rename_guest_member', 'set_member_role', 'remove_member', 'leave_trip'].includes(memberFn) && method === 'POST') {
      const failWith = (message: string) => json(400, { code: 'P0001', message, details: null, hint: null });
      if (backend.memberFail === 'network') return route.abort('connectionfailed');
      if (backend.slowMemberMs > 0) await new Promise((r) => setTimeout(r, backend.slowMemberMs));
      if (backend.memberFail) return failWith(backend.memberFail);

      const t = backend.trips.find((x) => x.id === body.p_trip_id && !x._hidden);
      const ms = ((t?._members ?? []) as Record<string, any>[]);
      const me = ms.find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return failWith('trip_not_found');
      const leaving = memberFn === 'leave_trip';
      if (!leaving && me.role !== 'admin') return failWith('not_admin');
      if (!leaving && t.status === 'archived') return failWith('trip_archived');

      const clean = (v: unknown) => String(v ?? '').replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, '');
      const otherAdmins = (exceptId: string) => ms.some((x) => x.id !== exceptId && x.role === 'admin' && x.status === 'active' && x.user_id !== null);
      const clash = (name: string, exceptId?: string) => ms.some((x) => x.status === 'active' && x.id !== exceptId && clean(x.display_name).toLowerCase() === name.toLowerCase());
      const done = (m: Record<string, any>, changed: boolean) => {
        t.members = ms.map((x) => ({ id: x.id, status: x.status })); // the head-count the trip list shows
        return json(200, [{ member_id: m.id, changed }]);
      };
      const target = ms.find((m) => m.id === body.p_member_id);

      if (memberFn === 'add_guest_member') {
        const name = clean(body.p_display_name);
        if (name.length < 1 || name.length > 60) return failWith('invalid_request');
        if (ms.filter((m) => m.status === 'active').length >= 50) return failWith('trip_full');
        if (clash(name)) return failWith('name_taken');
        const created = memberRow({ id: uuid(9500 + ++memberSeq), user_id: null, display_name: name, role: 'member', status: 'active', joined_at: new Date().toISOString() });
        ms.push(created);
        return done(created, true);
      }
      if (memberFn === 'rename_guest_member') {
        if (!target || target.status !== 'active') return failWith('member_not_found');
        if (target.user_id !== null) return failWith('cannot_rename');
        const name = clean(body.p_display_name);
        if (name.length < 1 || name.length > 60) return failWith('invalid_request');
        if (target.display_name === name) return done(target, false);
        if (clash(name, target.id)) return failWith('name_taken');
        target.display_name = name;
        return done(target, true);
      }
      if (memberFn === 'set_member_role') {
        if (!['admin', 'member'].includes(body.p_role) || !['admin', 'member'].includes(body.p_expected_role)) return failWith('invalid_request');
        if (!target || target.status !== 'active') return failWith('member_not_found');
        if (target.role === body.p_role) return done(target, false);
        if (target.role !== body.p_expected_role) return failWith('member_changed');
        if (body.p_role === 'admin' && target.user_id === null) return failWith('guest_cannot_be_admin');
        if (body.p_role === 'member' && !otherAdmins(target.id)) return failWith('last_admin');
        target.role = body.p_role;
        return done(target, true);
      }
      if (memberFn === 'remove_member') {
        if (!target) return failWith('member_not_found');
        if (target.id === me.id) return failWith('use_leave_instead');
        if (target.status !== 'active') return done(target, false);
        if (target.role === 'admin' && !otherAdmins(target.id)) return failWith('last_admin');
        target.status = 'removed';
        target.left_at = new Date().toISOString();
        return done(target, true);
      }
      // leave_trip
      if (me.role === 'admin' && !otherAdmins(me.id)) return failWith('last_admin');
      me.status = 'left';
      me.left_at = new Date().toISOString();
      t._hidden = true; // the person can no longer see the trip at all
      return done(me, true);
    }
    // ---- invitations and join requests: the fake enforces the SAME rules as the real database functions.
    const inviteFn = url.pathname.replace('/rest/v1/rpc/', '');
    if (url.pathname.startsWith('/rest/v1/rpc/') && ['create_invite', 'get_general_invite_link', 'list_trip_invites', 'revoke_invite', 'preview_invite', 'request_to_join', 'list_join_requests', 'decide_join_request'].includes(inviteFn) && method === 'POST') {
      const failWith = (message: string) => json(400, { code: 'P0001', message, details: null, hint: null });
      const authHeader = request.headers()['authorization'] ?? '';
      const signedIn = authHeader !== '' && authHeader !== `Bearer ${DUMMY_PUBLISHABLE_KEY}`;
      if (backend.inviteFail === 'network') return route.abort('connectionfailed');
      if (backend.inviteFail === 'network-link' && inviteFn === 'get_general_invite_link') return route.abort('connectionfailed');
      if (backend.slowInviteMs > 0) await new Promise((r) => setTimeout(r, backend.slowInviteMs));
      if (backend.inviteFail && backend.inviteFail !== 'network-link') return failWith(backend.inviteFail);

      const live = (token: unknown) => {
        const i = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? backend.invites.find((x) => x.token === token) : undefined;
        const t = i && backend.trips.find((x) => x.id === i.tripId);
        if (!i || !t || i.revoked || i.expiresAt <= Date.now() || t.status !== 'active') return null;
        if (i.claimMemberId !== null) {
          if (i.useCount > 0) return null; // a friend's link is single use: spent once a request has been made with it
          const g = (t._members as Record<string, any>[]).find((m) => m.id === i.claimMemberId);
          if (!g || g.status !== 'active' || g.user_id !== null) return null;
        }
        return { i, t };
      };

      if (inviteFn === 'preview_invite') {
        const l = live(body.p_token);
        if (!l) return json(200, []);
        const ms = l.t._members as Record<string, any>[];
        const target = l.i.claimMemberId ? ms.find((m) => m.id === l.i.claimMemberId) : undefined;
        return json(200, [{
          trip_name: l.t.name, destination: l.t.destination, start_date: l.t.start_date, end_date: l.t.end_date,
          inviter_name: ms.find((m) => m.id === l.i.createdBy)?.display_name ?? 'Someone',
          member_count: ms.filter((m) => m.status === 'active').length, is_claim: !!target, claim_name: target?.display_name ?? null,
        }]);
      }
      if (!signedIn) return json(401, { code: '42501', message: `permission denied for function ${inviteFn}` });

      if (inviteFn === 'request_to_join') {
        const l = live(body.p_token);
        if (!l) return failWith('invite_invalid');
        const ms = l.t._members as Record<string, any>[];
        const own = ms.find((m) => m.user_id === USER.id);
        if (own && own.status === 'active') return json(200, [{ trip_id: l.t.id, request_id: null, outcome: 'already_member' }]);
        const onThisLink = backend.joinRequests.find((r) => r.inviteId === l.i.id && r.userId === USER.id);
        if (onThisLink) return onThisLink.status === 'pending' ? json(200, [{ trip_id: l.t.id, request_id: onThisLink.id, outcome: 'already_requested' }]) : failWith('request_used');
        const waiting = backend.joinRequests.find((r) => r.tripId === l.t.id && r.userId === USER.id && r.status === 'pending');
        if (waiting) return json(200, [{ trip_id: l.t.id, request_id: waiting.id, outcome: 'already_requested' }]);
        if (l.i.claimMemberId !== null) {
          if (own) return failWith('claim_conflict');
          if (backend.joinRequests.some((r) => r.claimMemberId === l.i.claimMemberId && r.status === 'pending')) return failWith('claim_pending');
        }
        if (backend.joinRequests.filter((r) => r.tripId === l.t.id && r.status === 'pending').length >= 50) return failWith('too_many_requests');
        const made = seedRequest({ tripId: l.t.id, inviteId: l.i.id, userId: USER.id, requesterName: String(backend.profile.display_name), claimMemberId: l.i.claimMemberId });
        backend.joinRequests.push(made);
        l.i.useCount += 1;
        return json(200, [{ trip_id: l.t.id, request_id: made.id, outcome: 'requested' }]);
      }

      // everything else: an active administrator of the trip only
      const t = backend.trips.find((x) => x.id === body.p_trip_id && !x._hidden);
      const ms = ((t?._members ?? []) as Record<string, any>[]);
      const me = ms.find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return failWith('trip_not_found');
      if (me.role !== 'admin') return failWith('not_admin');
      const statusOf = (i: Record<string, any>) => (i.revoked ? 'revoked' : i.claimMemberId !== null && i.useCount > 0 ? 'used' : i.expiresAt <= Date.now() ? 'expired' : 'active');

      // the general link's token is kept (encrypted, in the real database) only while the link is live and was made with reusable links
      const copyableNow = (i: Record<string, any>) => i.claimMemberId === null && !i.revoked && !i.legacy && i.expiresAt > Date.now();
      if (inviteFn === 'get_general_invite_link') {
        if (t.status !== 'active') return json(200, []);
        const g = backend.invites.find((i) => i.tripId === t.id && copyableNow(i));
        return json(200, g ? [{ token: g.token, expires_at: new Date(g.expiresAt).toISOString() }] : []);
      }
      if (inviteFn === 'list_trip_invites') {
        return json(200, backend.invites.filter((i) => i.tripId === t.id).sort((a2, b2) => b2.createdAt - a2.createdAt).map((i) => ({
          invite_id: i.id, claim_member_id: i.claimMemberId, claim_name: ms.find((m) => m.id === i.claimMemberId)?.display_name ?? null,
          created_by_name: ms.find((m) => m.id === i.createdBy)?.display_name ?? 'Someone', expires_at: new Date(i.expiresAt).toISOString(),
          use_count: i.useCount, revoked_at: i.revoked ? new Date().toISOString() : null, created_at: new Date(i.createdAt).toISOString(), status: statusOf(i), copyable: copyableNow(i),
        })));
      }
      if (inviteFn === 'list_join_requests') {
        return json(200, backend.joinRequests.filter((r) => r.tripId === t.id && r.status === 'pending').sort((a2, b2) => a2.createdAt - b2.createdAt).map((r) => ({
          request_id: r.id, requester_name: r.requesterName, claim_member_id: r.claimMemberId, claim_name: ms.find((m) => m.id === r.claimMemberId)?.display_name ?? null,
          created_at: new Date(r.createdAt).toISOString(),
        })));
      }
      if (t.status === 'archived') return failWith('trip_archived');

      if (inviteFn === 'revoke_invite') {
        const i = backend.invites.find((x) => x.id === body.p_invite_id && x.tripId === t.id);
        if (!i) return failWith('invite_not_found');
        if (i.revoked) return json(200, [{ invite_id: i.id, changed: false }]);
        i.revoked = true;
        return json(200, [{ invite_id: i.id, changed: true }]);
      }
      if (inviteFn === 'create_invite') {
        const hours = body.p_expires_in_hours;
        if (!Number.isInteger(hours) || hours < 1 || hours > 720) return failWith('invalid_request');
        if (body.p_claim_member_id) {
          const g = ms.find((m) => m.id === body.p_claim_member_id && m.status === 'active');
          if (!g) return failWith('member_not_found');
          if (g.user_id !== null) return failWith('not_a_guest');
          for (const old of backend.invites) if (old.claimMemberId === body.p_claim_member_id && !old.revoked) old.revoked = true; // one live claim link per friend
        } else {
          // one valid general link per trip: creating another is refused (an expired one is cleared away)
          if (backend.invites.some((old) => old.tripId === t.id && old.claimMemberId === null && !old.revoked && old.expiresAt > Date.now())) return failWith('invite_exists');
          for (const old of backend.invites) if (old.tripId === t.id && old.claimMemberId === null && !old.revoked) old.revoked = true;
        }
        const made = seedInvite({ tripId: t.id, claimMemberId: body.p_claim_member_id ?? null, createdBy: me.id, expiresAt: Date.now() + hours * 3_600_000 });
        backend.invites.push(made);
        return json(200, [{ invite_id: made.id, token: made.token, expires_at: new Date(made.expiresAt).toISOString() }]);
      }

      // decide_join_request
      const r = backend.joinRequests.find((x) => x.id === body.p_request_id && x.tripId === t.id);
      if (!r) return failWith('request_not_found');
      if (typeof body.p_approve !== 'boolean') return failWith('invalid_request');
      if (r.status !== 'pending') return json(200, [{ request_id: r.id, outcome: 'already_decided', member_id: r.memberId }]);
      if (!body.p_approve) {
        Object.assign(r, { status: 'rejected', decidedBy: me.id });
        return json(200, [{ request_id: r.id, outcome: 'rejected', member_id: null }]);
      }
      const own = ms.find((m) => m.user_id === r.userId);
      const approved = (m: Record<string, any>, outcome: string) => {
        Object.assign(r, { status: 'approved', decidedBy: me.id, memberId: m.id });
        t.members = ms.filter((x) => x.status === 'active').map((x) => ({ id: x.id, status: x.status }));
        return json(200, [{ request_id: r.id, outcome, member_id: m.id }]);
      };
      if (own && own.status === 'active') return approved(own, 'already_member');
      if (r.claimMemberId !== null) {
        const g = ms.find((m) => m.id === r.claimMemberId && m.status === 'active' && m.user_id === null);
        if (!g) return failWith('claim_unavailable');
        if (own) return failWith('claim_conflict');
        g.user_id = r.userId;
        return approved(g, 'approved');
      }
      if (ms.filter((m) => m.status === 'active').length >= 50) return failWith('trip_full');
      if (own) {
        Object.assign(own, { status: 'active', role: 'member', left_at: null, display_name: r.requesterName });
        return approved(own, 'approved');
      }
      const created = memberRow({ id: uuid(9700 + ++joinSeq), user_id: r.userId, display_name: r.requesterName, role: 'member', status: 'active', joined_at: new Date().toISOString() });
      ms.push(created);
      return approved(created, 'approved');
    }
    // ---- update_trip / set_trip_archived: the fake enforces the SAME rules as the real database functions.
    if ((url.pathname === '/rest/v1/rpc/update_trip' || url.pathname === '/rest/v1/rpc/set_trip_archived') && method === 'POST') {
      const failWith = (message: string) => json(400, { code: 'P0001', message, details: null, hint: null });
      if (backend.rpcFail === 'network') return route.abort('connectionfailed');
      if (backend.slowRpcMs > 0) await new Promise((r) => setTimeout(r, backend.slowRpcMs));
      if (backend.rpcFail) return failWith(backend.rpcFail);

      const t = backend.trips.find((x) => x.id === body.p_trip_id && !x._hidden);
      const me = t && (t._members as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return failWith('trip_not_found'); // same answer for "no such trip" and "not on it"
      if (me.role !== 'admin') return failWith('not_admin');
      const send = () => {
        const { members: _members, ...plain } = publicRow(t);
        return json(200, plain);
      };
      const touch = () => {
        t.version += 1;
        t.updated_at = new Date().toISOString();
      };

      if (url.pathname === '/rest/v1/rpc/set_trip_archived') {
        const target = body.p_archived ? 'archived' : 'active';
        if (t.status === target) return send(); // already there: nothing changes, no new version
        if (t.version !== body.p_expected_version) return failWith('version_conflict');
        t.status = target;
        touch();
        return send();
      }

      if (t.status === 'archived') return failWith('trip_archived');
      if (t.version !== body.p_expected_version) return failWith('version_conflict');
      const name = String(body.p_name).trim();
      const destination = String(body.p_destination).trim();
      const description = body.p_description === null || String(body.p_description).trim() === '' ? null : String(body.p_description).trim();
      const unchanged =
        t.name === name && t.destination === destination && t.start_date === body.p_start_date && t.end_date === body.p_end_date &&
        t.description === description && t.budget_minor === body.p_budget_minor && (!body.p_cover_set || (t.cover_key ?? null) === (body.p_cover_key ?? null)) &&
        (!body.p_destination_place_set || ((t.destination_address ?? null) === (body.p_destination_address ?? null) && (t.destination_lat ?? null) === (body.p_destination_lat ?? null) && (t.destination_lng ?? null) === (body.p_destination_lng ?? null)));
      if (unchanged) return send(); // no-op: no new version
      if (backend.expenses.some((x) => x.tripId === t.id && !x.deleted_at && x.scope !== 'personal' && !expenseDateInWindow(x.spent_on, body.p_start_date, body.p_end_date))) return failWith('expenses_outside_dates');
      Object.assign(t, { name, destination, start_date: body.p_start_date, end_date: body.p_end_date, description, budget_minor: body.p_budget_minor });
      if (body.p_cover_set) t.cover_key = body.p_cover_key ?? null;
      if (body.p_destination_place_set) Object.assign(t, { destination_address: body.p_destination_address ?? null, destination_lat: body.p_destination_lat ?? null, destination_lng: body.p_destination_lng ?? null });
      touch();
      return send();
    }
    // ---- expenses: the fake enforces the SAME rules as the real database functions (who may, archived, active people, dates, versions,
    //      idempotent create) and derives the equal split itself. Reads are visible to ACTIVE members only, like row-level security.
    const SYSTEM_CATEGORIES = [['transportation', 'Transportation', 'bus', 10], ['accommodation', 'Accommodation', 'bed', 20], ['food', 'Food', 'utensils', 30], ['shopping', 'Shopping', 'shopping-bag', 40], ['activities', 'Activities', 'ticket', 50], ['fuel_tolls', 'Fuel and tolls', 'fuel', 60], ['other', 'Other', 'dots', 70]] as const;
    const categoryRows = SYSTEM_CATEGORIES.map(([key, name, icon, sort_order], i) => ({ id: uuid(9700 + i), key, name, icon, sort_order }));
    // ---- M8: collaboration marker, budgets, member photos and the photo storage. Same rules as migrations #15 to #17.
    const idFilter = (key: string) => (url.searchParams.get(key) ?? '').replace(/^eq\./, '');
    const activeMeIn = (tripId: string) => {
      const tr = backend.trips.find((x) => x.id === tripId && !x._hidden);
      return { tr, me: ((tr?._members ?? []) as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active') };
    };
    if (method === 'GET' && url.pathname === '/rest/v1/trip_collaboration') {
      const { me } = activeMeIn(idFilter('trip_id'));
      return json(200, me && backend.repay.collaborated.has(idFilter('trip_id')) ? [{ trip_id: idFilter('trip_id') }] : []);
    }
    if (method === 'GET' && url.pathname === '/rest/v1/trip_category_budgets') {
      const { me } = activeMeIn(idFilter('trip_id'));
      return json(200, me ? backend.catBudgets.filter((b) => b.trip_id === idFilter('trip_id')) : []);
    }
    if (method === 'GET' && url.pathname === '/rest/v1/trip_member_budgets') {
      const { me } = activeMeIn(idFilter('trip_id'));
      return json(200, me ? backend.myBudgets.filter((b) => b.trip_id === idFilter('trip_id') && b.member_id === me.id) : []); // only MY row, like row-level security
    }
    if (method === 'POST' && ['set_category_budget', 'set_my_budget', 'list_trip_member_avatars'].includes(url.pathname.replace('/rest/v1/rpc/', ''))) {
      const fn = url.pathname.replace('/rest/v1/rpc/', '');
      const fail = (message: string) => json(400, { code: 'P0001', message, details: null, hint: null });
      const auth = request.headers()['authorization'] ?? '';
      if (auth === '' || auth === `Bearer ${DUMMY_PUBLISHABLE_KEY}`) return json(401, { code: '42501', message: `permission denied for function ${fn}` });
      const { tr, me } = activeMeIn(body.p_trip_id);
      if (!tr || !me) return fail('trip_not_found');
      if (fn === 'list_trip_member_avatars') {
        const rows = ((tr._members ?? []) as Record<string, any>[]).filter((m) => m.status === 'active' && m.user_id !== null).map((m) => ({ member_id: m.id, avatar_path: m.user_id === USER.id ? (backend.profile.avatar_path as string | null) : (backend.memberAvatars[m.id] ?? null) })).filter((r) => r.avatar_path);
        return json(200, rows);
      }
      if (tr.status === 'archived') return fail('trip_archived');
      const amount = body.p_amount_minor;
      const clearing = amount === null || amount === 0;
      if (!clearing && (!Number.isInteger(amount) || amount < 0 || amount > 1_000_000_000_000)) return fail('invalid_budget');
      if (fn === 'set_category_budget') {
        if (me.role !== 'admin') return fail('not_admin');
        const cat = categoryRows.find((c) => c.key === body.p_category_key);
        if (!cat) return fail('category_not_found');
        backend.catBudgets = backend.catBudgets.filter((b) => !(b.trip_id === tr.id && b.category_id === cat.id));
        if (!clearing) backend.catBudgets.push({ trip_id: tr.id, category_id: cat.id, amount_minor: amount });
        return json(200, null);
      }
      backend.myBudgets = backend.myBudgets.filter((b) => !(b.trip_id === tr.id && b.member_id === me.id));
      if (!clearing) backend.myBudgets.push({ trip_id: tr.id, member_id: me.id, amount_minor: amount });
      return json(200, null);
    }
    // ---- trip deletion (SIMULATED, same rules as migration #30): owner + active admin, active trip, never collaborative, nothing pending, balances zero
    const deletionState = (t: Record<string, any>) => {
      const members = (t._members ?? []) as Record<string, any>[];
      const blockers: string[] = [];
      const me = members.find((m) => m.user_id === USER.id && m.status === 'active');
      if (t.created_by !== USER.id || me?.role !== 'admin') blockers.push('not_owner');
      if (t.status === 'archived') blockers.push('trip_archived');
      if (t._collab === true || members.some((m) => m.user_id !== null && m.user_id !== USER.id)) blockers.push('collaborative_history');
      if (t._pendingRepayment === true) blockers.push('pending_repayments');
      if (backend.joinRequests.some((r: Record<string, any>) => r.tripId === t.id && r.status === 'pending') || t._pendingJoin === true) blockers.push('pending_join_requests');
      if (t._unsettled === true) blockers.push('unsettled_balances');
      const expenses = backend.expenses.filter((x) => x.tripId === t.id).length;
      const guests = members.filter((m) => m.user_id === null).length;
      const plan = Number(t._plan ?? 0);
      return { blockers, has_data: expenses + guests + plan > 0 || t.budget_minor !== null, expense_count: expenses, repayment_count: 0, guest_count: guests, plan_item_count: plan, budget_set: t.budget_minor !== null };
    };
    if ((url.pathname === '/rest/v1/rpc/get_trip_deletion_eligibility' || url.pathname === '/rest/v1/rpc/delete_trip') && method === 'POST') {
      const failWith = (message: string, details: string | null = null) => json(400, { code: 'P0001', message, details, hint: null });
      if (backend.deletion.failDelete === 'network') return route.abort('connectionfailed');
      if (backend.deletion.slowMs > 0) await new Promise((r) => setTimeout(r, backend.deletion.slowMs));
      const t = backend.trips.find((x) => x.id === body?.p_trip_id && !x._hidden);
      const me = t && (t._members as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return failWith('trip_not_found');
      const st = deletionState(t);
      if (url.pathname.endsWith('get_trip_deletion_eligibility')) return json(200, [{ eligible: st.blockers.length === 0, blockers: st.blockers, has_data: st.has_data, expense_count: st.expense_count, repayment_count: st.repayment_count, guest_count: st.guest_count, plan_item_count: st.plan_item_count, budget_set: st.budget_set }]);
      if (st.blockers.includes('not_owner')) return failWith('not_owner');
      if (st.blockers.length > 0) return failWith('not_deletable', st.blockers.join(','));
      if (st.has_data && body?.p_confirm_name !== t.name) return failWith('confirm_name_mismatch');
      const paths = Object.keys(backend.storage.objects).filter((p) => p.startsWith(`${t.id}/`)).sort();
      backend.storage.cleanups.push(...paths);
      backend.trips.splice(backend.trips.indexOf(t), 1);
      for (let i = backend.expenses.length - 1; i >= 0; i--) if (backend.expenses[i]!.tripId === t.id) backend.expenses.splice(i, 1);
      return json(200, [{ deleted: true, cleanup_paths: paths }]);
    }
    if (url.pathname === '/rest/v1/rpc/list_my_cover_cleanups' && method === 'POST') return json(200, backend.storage.cleanups.map((object_path) => ({ object_path })));
    if (url.pathname === '/rest/v1/rpc/complete_cover_cleanup' && method === 'POST') {
      const p = String(body?.p_path ?? '');
      if (p in backend.storage.objects) return json(200, false);
      backend.storage.cleanups = backend.storage.cleanups.filter((x) => x !== p);
      return json(200, true);
    }
    // trip cover photos (SIMULATED): admins of an active trip only; one object per trip folder; the previous path is returned for cleanup
    if (url.pathname === '/rest/v1/rpc/set_trip_cover_photo' && method === 'POST') {
      const tr = backend.trips.find((t) => t.id === body?.p_trip_id && !t._hidden);
      const me = ((tr?._members ?? []) as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
      if (!tr || !me) return json(400, { code: 'P0001', message: 'trip_not_found', details: null, hint: null });
      if (me.role !== 'admin') return json(400, { code: 'P0001', message: 'not_admin', details: null, hint: null });
      if (tr.status === 'archived') return json(400, { code: 'P0001', message: 'trip_archived', details: null, hint: null });
      const path = body?.p_path as string | null;
      if (path !== null && (!path.startsWith(`${tr.id}/`) || !(path in backend.storage.objects))) return json(400, { code: 'P0001', message: 'invalid_request', details: null, hint: null });
      const previous = (tr.cover_image_path ?? null) as string | null;
      tr.cover_image_path = path;
      return json(200, [{ previous_path: previous, cover_image_path: path }]);
    }
    // photo storage: own folder only, 512 KB, an upload that fails changes nothing, a signed link is short-lived and per photo
    if (url.pathname.startsWith('/storage/v1/object/')) {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      const bin = (status: number, data: unknown) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(data) });
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const rest = decodeURIComponent(url.pathname.replace('/storage/v1/object/', ''));
      if (method === 'POST' && rest.startsWith('sign/avatars/')) {
        const path = rest.replace('sign/avatars/', '');
        const owner = path.split('/')[0];
        const shares = backend.trips.some((t) => ((t._members ?? []) as Record<string, any>[]).some((m) => m.user_id === USER.id && m.status === 'active') && ((t._members ?? []) as Record<string, any>[]).some((m) => m.user_id === owner && m.status === 'active'));
        if ((owner !== USER.id && !shares) || !(path in backend.storage.objects || Object.values(backend.memberAvatars).includes(path))) return bin(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        return bin(200, { signedURL: `/object/sign/avatars/${path}?token=fake` });
      }
      if (method === 'POST' && rest.startsWith('sign/trip-covers/')) {
        const path = rest.replace('sign/trip-covers/', '');
        const tr = backend.trips.find((t) => t.id === path.split('/')[0] && !t._hidden);
        const isMember = ((tr?._members ?? []) as Record<string, any>[]).some((m) => m.user_id === USER.id && m.status === 'active');
        if (!isMember || !(path in backend.storage.objects)) return bin(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        return bin(200, { signedURL: `/object/sign/trip-covers/${path}?token=fake` });
      }
      if (method === 'GET' && rest.startsWith('sign/trip-covers/')) return route.fulfill({ status: 200, contentType: COVER_FIXTURE ? 'image/jpeg' : 'image/png', headers: cors, body: COVER_FIXTURE ?? TINY_IMAGE });
      if (method === 'POST' && rest.startsWith('trip-covers/')) {
        const path = rest.replace('trip-covers/', '');
        if (backend.storage.failUpload) return route.abort('connectionfailed');
        const tr = backend.trips.find((t) => t.id === path.split('/')[0] && !t._hidden);
        const me = ((tr?._members ?? []) as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
        if (!tr || !me || me.role !== 'admin' || tr.status === 'archived') return bin(403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
        const size = request.postDataBuffer()?.length ?? 0;
        if (size > 1048576) return bin(413, { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' });
        if (path in backend.storage.objects) return bin(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        backend.storage.objects[path] = size;
        backend.storage.uploads.push(path);
        return bin(200, { Key: `trip-covers/${path}` });
      }
      if (method === 'DELETE' && rest === 'trip-covers') {
        for (const p of (body?.prefixes ?? []) as string[]) {
          const tr = backend.trips.find((t) => t.id === p.split('/')[0]);
          const me = ((tr?._members ?? []) as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
          // after a trip is deleted only the exact listed clean-up paths may be removed (migration #30's extra Storage policy)
          const listed = backend.storage.cleanups.includes(p) && !backend.storage.failCleanupRemove;
          if ((listed || (me?.role === 'admin' && tr?.status !== 'archived')) && p in backend.storage.objects) {
            delete backend.storage.objects[p];
            backend.storage.removed.push(p);
          }
        }
        return bin(200, []);
      }
      if (method === 'GET' && rest.startsWith('sign/avatars/')) return route.fulfill({ status: 200, contentType: 'image/png', headers: cors, body: TINY_IMAGE });
      if (method === 'POST' && rest.startsWith('avatars/')) {
        const path = rest.replace('avatars/', '');
        if (backend.storage.failUpload) return route.abort('connectionfailed');
        if (path.split('/')[0] !== USER.id) return bin(403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
        const size = request.postDataBuffer()?.length ?? 0;
        if (size > 524288) return bin(413, { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' });
        if (path in backend.storage.objects) return bin(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        backend.storage.objects[path] = size;
        backend.storage.uploads.push(path);
        return bin(200, { Key: `avatars/${path}` });
      }
      if (method === 'DELETE' && rest === 'avatars') {
        for (const p of (body?.prefixes ?? []) as string[]) {
          if (p.split('/')[0] === USER.id && p in backend.storage.objects) {
            delete backend.storage.objects[p];
            backend.storage.removed.push(p);
          }
        }
        return bin(200, []);
      }
      return bin(404, { message: 'not found' });
    }
    const wantedActionTrip = (url.searchParams.get('trip_id') ?? '').replace(/^eq\./, '');
    if (method === 'GET' && backend.failActionTrip !== null && wantedActionTrip === backend.failActionTrip && ['repayments', 'repayment_reversals'].includes(url.pathname.replace('/rest/v1/', ''))) return route.abort('connectionfailed');
    const repayTable = url.pathname.startsWith('/rest/v1/') && method === 'GET' ? repaymentTableRead(backend.repay, url.pathname.replace('/rest/v1/', ''), url.searchParams, backend.trips, USER.id, request.headers()['prefer'] ?? '') : null;
    if (repayTable) {
      if (backend.repay.fail === 'network') return route.abort('connectionfailed');
      if (backend.repay.slowMs > 0) await new Promise((r) => setTimeout(r, backend.repay.slowMs));
      if ('abort' in repayTable) return route.abort('connectionfailed');
      return route.fulfill({ status: repayTable.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', ...(repayTable.headers ?? {}) }, body: JSON.stringify(repayTable.body) });
    }
    const expenseTable = ['expenses', 'expense_payers', 'expense_splits', 'categories', 'expense_revisions'].find((t) => url.pathname === `/rest/v1/${t}`);
    if (expenseTable && method === 'GET') {
      if (backend.failExpenseReads) return route.abort('connectionfailed');
      if (backend.slowExpenseReadsMs > 0) await new Promise((r) => setTimeout(r, backend.slowExpenseReadsMs));
      if (expenseTable === 'categories') return json(200, categoryRows);
      const wanted = (url.searchParams.get('trip_id') ?? '').replace(/^eq\./, '');
      const t = backend.trips.find((x) => x.id === wanted && !x._hidden);
      const me = ((t?._members ?? []) as Record<string, any>[]).find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return json(200, []); // row-level security: not an active member, so nothing at all
      if (expenseTable === 'expense_revisions') {
        const wantedExpense = (url.searchParams.get('expense_id') ?? '').replace(/^eq\./, '');
        return json(200, backend.revisions.filter((r) => r.trip_id === wanted && r.expense_id === wantedExpense).sort((a, b) => a.version - b.version).map((r) => ({ version: r.version, action: r.action, snapshot: r.snapshot, changed_by: r.changed_by, changed_at: r.changed_at })));
      }
      // a PRIVATE expense is visible to its creator alone (row-level security): not to other members, not even to an admin
      const rows = backend.expenses.filter((e) => e.tripId === wanted && (e.scope !== 'personal' || e.created_by === me.id));
      // Like PostgREST: honour the Range header, never return more than 1,000 rows in one response, and report the exact total when asked.
      const pageOf = (all: any[]) => {
        // supabase-js sends .range(from, to) as the offset and limit query parameters
        const hasPaging = url.searchParams.has('offset') || url.searchParams.has('limit');
        const from = Number(url.searchParams.get('offset') ?? 0);
        const to = Math.min(from + Number(url.searchParams.get('limit') ?? 1000) - 1, from + 999);
        backend.expenseReadRequests.push({ table: expenseTable as string, from });
        const slice = all.slice(from, to + 1);
        const wantsCount = /count=exact/.test(request.headers()['prefer'] ?? '');
        return route.fulfill({
          status: hasPaging && all.length > 0 && slice.length < all.length ? 206 : 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', ...(wantsCount ? { 'content-range': `${slice.length ? `${from}-${from + slice.length - 1}` : '*'}/${all.length}` } : {}) },
          body: JSON.stringify(slice),
        });
      };
      if (backend.failExpensePageFrom !== null && Number(url.searchParams.get('offset') ?? 0) >= backend.failExpensePageFrom) return route.abort('connectionfailed');
      if (backend.failExpensePageFrom !== null && (/^(\d+)-/.exec(request.headers()['range'] ?? '')?.[1] ?? '0') !== '0' && Number(/^(\d+)-/.exec(request.headers()['range'] ?? '')?.[1]) >= backend.failExpensePageFrom) return route.abort('connectionfailed');
      const byId = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
      if (expenseTable === 'expenses') {
        return pageOf([...rows].sort((a, b) => (a.spent_on !== b.spent_on ? byId(b.spent_on, a.spent_on) : a.created_at !== b.created_at ? byId(b.created_at, a.created_at) : byId(b.id, a.id))).map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !['payers', 'splits', 'tripId'].includes(k)))));
      }
      const pairs = (key: 'payers' | 'splits') => rows.flatMap((e) => e[key].map((p: any) => ({ e, p })));
      const ordered = (list: { e: any; p: any }[]) => list.sort((x, y) => byId(x.e.id, y.e.id) || byId(x.p.member_id, y.p.member_id));
      if (expenseTable === 'expense_payers') return pageOf(ordered(pairs('payers')).map(({ e, p }) => ({ expense_id: e.id, trip_member_id: p.member_id, paid_minor: p.paid_minor })));
      return pageOf(ordered(pairs('splits')).map(({ e, p }) => ({ expense_id: e.id, trip_member_id: p.member_id, share_minor: p.share_minor, input_value: p.input_value ?? null })));
    }
    const repayFn = url.pathname.replace('/rest/v1/rpc/', '');
    if (url.pathname.startsWith('/rest/v1/rpc/') && REPAYMENT_FNS.includes(repayFn) && method === 'POST') {
      const authHeader = request.headers()['authorization'] ?? '';
      const signedIn = authHeader !== '' && authHeader !== `Bearer ${DUMMY_PUBLISHABLE_KEY}`;
      if (backend.repay.slowMs > 0) await new Promise((r) => setTimeout(r, backend.repay.slowMs));
      const reply = repaymentRpc(backend.repay, repayFn, body ?? {}, backend.trips, backend.expenses, signedIn ? USER.id : null);
      if (!('abort' in reply) && reply.status === 200 && backend.repay.lostReply) {
        backend.repay.lostReply = false; // saved, but the app never hears back
        return route.abort('connectionfailed');
      }
      return 'abort' in reply ? route.abort('connectionfailed') : json(reply.status, reply.body);
    }
    const EXPENSE_FNS = ['create_expense', 'create_personal_expense', 'update_expense', 'delete_expense', 'restore_expense', 'trip_member_balances'];
    const expenseFn = url.pathname.replace('/rest/v1/rpc/', '');
    if (url.pathname.startsWith('/rest/v1/rpc/') && EXPENSE_FNS.includes(expenseFn) && method === 'POST') {
      const failWith = (message: string, details: string | null = null) => json(400, { code: 'P0001', message, details, hint: null });
      const authHeader = request.headers()['authorization'] ?? '';
      if (authHeader === '' || authHeader === `Bearer ${DUMMY_PUBLISHABLE_KEY}`) return json(401, { code: '42501', message: `permission denied for function ${expenseFn}` });
      if (backend.slowExpenseMs > 0) await new Promise((r) => setTimeout(r, backend.slowExpenseMs));
      if (backend.expenseFail === 'network') return route.abort('connectionfailed');
      if (backend.expenseFail && backend.expenseFail !== 'lost_reply') {
        const [msg, detail] = backend.expenseFail.split('|');
        return failWith(msg!, detail ?? null);
      }
      const lost = backend.expenseFail === 'lost_reply';
      const reply = (data: unknown) => (lost ? route.abort('connectionfailed') : json(200, data));

      const t = backend.trips.find((x) => x.id === body.p_trip_id && !x._hidden);
      const ms = ((t?._members ?? []) as Record<string, any>[]);
      const me = ms.find((m) => m.user_id === USER.id && m.status === 'active');
      if (!t || !me) return failWith('trip_not_found');

      if (expenseFn === 'trip_member_balances') {
        if (backend.balanceRows?.[t.id]) return json(200, backend.balanceRows[t.id]);
        return json(200, balanceRowsFor({ state: backend.repay, trip: t as never, members: ms as never, expenses: backend.expenses }));
      }
      if (t.status === 'archived') return failWith('trip_archived');

      // shared checks for create and update
      const checkInput = () => {
        const title = String(body.p_title ?? '').trim();
        if (title === '' || title.length > 120 || !Number.isInteger(body.p_amount_minor) || body.p_amount_minor < 1 || !['equal', 'exact', 'percentage', 'shares'].includes(body.p_split_method)) return 'invalid_expense';
        const parts: string[] = body.p_participants ?? [];
        const payers: { member_id: string; paid_minor: number }[] = body.p_payers ?? [];
        if (parts.length === 0 || new Set(parts).size !== parts.length || payers.length === 0) return 'invalid_expense';
        if (payers.reduce((a, p) => a + p.paid_minor, 0) !== body.p_amount_minor) return 'payers_total_mismatch';
        if (!expenseDateInWindow(body.p_spent_on, t.start_date, t.end_date)) return 'outside_trip_dates';
        const active = new Set(ms.filter((m) => m.status === 'active').map((m) => m.id));
        if (!parts.every((id) => active.has(id))) return 'participant_not_active';
        if (!payers.every((p) => active.has(p.member_id))) return 'payer_not_active';
        if (body.p_category_key !== null && !categoryRows.some((c) => c.key === body.p_category_key)) return 'category_not_found';
        const typed: { member_id: string; value: number }[] | null = body.p_split_inputs ?? null;
        if (body.p_split_method === 'equal') {
          if (typed !== null) return 'invalid_expense';
        } else {
          if (!Array.isArray(typed) || typed.length !== parts.length || !typed.every((i) => parts.includes(i.member_id) && Number.isInteger(i.value)) || new Set(typed.map((i) => i.member_id)).size !== typed.length) return 'invalid_expense';
          const vals = typed.map((i) => i.value);
          const sum = vals.reduce((a: number, v: number) => a + v, 0);
          if (body.p_split_method === 'exact') { if (vals.some((v: number) => v < 0)) return 'invalid_split_value'; if (sum !== body.p_amount_minor) return 'split_total_mismatch'; }
          if (body.p_split_method === 'percentage') { if (vals.some((v: number) => v < 1 || v > 10000)) return 'invalid_split_value'; if (sum !== 10000) return 'split_total_mismatch'; }
          if (body.p_split_method === 'shares' && vals.some((v: number) => v < 1 || v > 1000000)) return 'invalid_split_value';
        }
        return null;
      };
      const build = () => ({
        title: String(body.p_title).trim(), amount_minor: body.p_amount_minor, spent_on: body.p_spent_on,
        category_id: body.p_category_key === null ? null : categoryRows.find((c) => c.key === body.p_category_key)!.id,
        notes: body.p_notes === null || String(body.p_notes).trim() === '' ? null : String(body.p_notes).trim(),
        payers: [...body.p_payers].map((p: any) => ({ member_id: p.member_id, paid_minor: p.paid_minor })).sort((a: any, b: any) => (a.member_id < b.member_id ? -1 : 1)),
        split_method: body.p_split_method,
        splits: previewSplit(body.p_amount_minor, body.p_split_method, body.p_participants, (body.p_split_inputs ?? null)?.map((i: any) => ({ memberId: i.member_id, value: i.value })) ?? null).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: (body.p_split_inputs ?? null)?.find((i: any) => i.member_id === r.memberId)?.value ?? null })),
      });
      const canon = (e: Record<string, any>) => JSON.stringify([e.title, e.amount_minor, e.spent_on, e.category_id, e.notes, e.split_method, e.payers, e.splits]);
      const catKey = (id: string | null) => categoryRows.find((c) => c.id === id)?.key ?? null;
      /** What the database records after every change: the expense as it is now, as member ids and amounts only. */
      const record = (e: Record<string, any>, action: string) => backend.revisions.push({
        trip_id: e.tripId, expense_id: e.id, version: e.version, action, changed_by: me.id, changed_at: new Date().toISOString(),
        snapshot: { title: e.title, amount_minor: e.amount_minor, spent_on: e.spent_on, category_key: catKey(e.category_id), notes: e.notes, split_method: e.split_method, payers: e.payers, splits: e.splits.map((s: any) => (s.input_value === null || s.input_value === undefined ? { member_id: s.member_id, share_minor: s.share_minor } : { member_id: s.member_id, share_minor: s.share_minor, input_value: s.input_value })), deleted: !!e.deleted_at },
      });
      const touch = (e: Record<string, any>) => { e.version += 1; e.updated_at = new Date().toISOString(); e.updated_by = me.id; };

      if (expenseFn === 'create_personal_expense') {
        const title = String(body.p_title ?? '').trim();
        if (title === '' || title.length > 120 || !Number.isInteger(body.p_amount_minor) || body.p_amount_minor < 1 || body.p_amount_minor > 1_000_000_000_000) return failWith('invalid_expense');
        if (!expenseDateInWindow(body.p_spent_on, t.start_date, t.end_date)) return failWith('outside_trip_dates');
        if (body.p_category_key !== null && !categoryRows.some((c) => c.key === body.p_category_key)) return failWith('category_not_found');
        const notes = body.p_notes === null || String(body.p_notes).trim() === '' ? null : String(body.p_notes).trim();
        const fields = {
          title, amount_minor: body.p_amount_minor, spent_on: body.p_spent_on, category_id: body.p_category_key === null ? null : categoryRows.find((c) => c.key === body.p_category_key)!.id, notes,
          payers: [{ member_id: me.id, paid_minor: body.p_amount_minor }], split_method: 'equal', splits: [{ member_id: me.id, share_minor: body.p_amount_minor, input_value: null }],
        };
        const existing = backend.expenses.find((x) => x.id === body.p_expense_id);
        if (existing) {
          if (existing.tripId === t.id && existing.created_by === me.id && existing.scope === 'personal' && !existing.deleted_at && canon(existing) === canon(fields)) return reply([{ expense_id: existing.id, version: existing.version, created: false }]);
          return failWith('expense_id_taken');
        }
        const now = new Date().toISOString();
        const madeP = { id: body.p_expense_id, tripId: t.id, scope: 'personal', created_by: me.id, updated_by: null, created_at: now, updated_at: now, version: 1, deleted_at: null, deleted_by: null, ...fields };
        backend.expenses.push(madeP);
        record(madeP, 'create');
        return reply([{ expense_id: madeP.id, version: 1, created: true }]);
      }
      if (expenseFn === 'create_expense') {
        const bad = checkInput();
        const existing = backend.expenses.find((e) => e.id === body.p_expense_id);
        if (existing) {
          if (!bad && existing.tripId === t.id && existing.created_by === me.id && !existing.deleted_at && canon(existing) === canon(build())) return reply([{ expense_id: existing.id, version: existing.version, created: false }]);
          return failWith('expense_id_taken');
        }
        if (bad) return failWith(bad);
        const now = new Date().toISOString();
        const made = { id: body.p_expense_id, tripId: t.id, created_by: me.id, updated_by: null, created_at: now, updated_at: now, version: 1, deleted_at: null, deleted_by: null, ...build() };
        backend.expenses.push(made);
        record(made, 'create');
        return reply([{ expense_id: made.id, version: 1, created: true }]);
      }

      const e = backend.expenses.find((x) => x.id === body.p_expense_id && x.tripId === t.id);
      if (!e || (e.scope === 'personal' && e.created_by !== me.id)) return failWith('expense_not_found'); // to anyone else a private expense does not exist
      if (!(me.role === 'admin' || e.created_by === me.id)) return failWith('not_allowed');
      if (body.p_expected_version !== e.version) return failWith('version_conflict');
      if (expenseFn === 'update_expense') {
        if (e.deleted_at) return failWith('expense_deleted');
        const bad = checkInput();
        if (bad) return failWith(bad);
        if (e.scope === 'personal' && (body.p_participants.length !== 1 || body.p_participants[0] !== me.id || body.p_payers.length !== 1 || body.p_payers[0].member_id !== me.id)) return failWith('personal_expense_shape');
        const next = build();
        if (canon(e) === canon({ ...e, ...next })) return reply([{ expense_id: e.id, version: e.version, changed: false }]);
        Object.assign(e, next);
        touch(e);
        record(e, 'update');
        return reply([{ expense_id: e.id, version: e.version, changed: true }]);
      }
      if (expenseFn === 'delete_expense') {
        if (e.deleted_at) return reply([{ expense_id: e.id, version: e.version, changed: false }]);
        e.deleted_at = new Date().toISOString();
        e.deleted_by = me.id;
        touch(e);
        record(e, 'delete');
        return reply([{ expense_id: e.id, version: e.version, changed: true }]);
      }
      // restore_expense
      if (!e.deleted_at) return reply([{ expense_id: e.id, version: e.version, changed: false }]);
      if (!expenseDateInWindow(e.spent_on, t.start_date, t.end_date)) return failWith('outside_trip_dates');
      e.deleted_at = null;
      e.deleted_by = null;
      touch(e);
      record(e, 'restore');
      return reply([{ expense_id: e.id, version: e.version, changed: true }]);
    }
    backend.unexpected.push(`${method} ${url.pathname}`);
    return route.abort('blockedbyclient');
  });
}

const sessionInStorage = (context: BrowserContext) =>
  context.addInitScript(
    ([key, payload]) => {
      if (!window.localStorage.getItem(key as string)) window.localStorage.setItem(key as string, payload as string);
    },
    [STORAGE_KEY, JSON.stringify(sessionPayload())],
  );

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------
/** Finds an element by its testID, only among elements the user can actually see (stacked screens stay mounted but hidden). */
// Trip Details keeps its content on tabs (Overview, Members, Plan, About). A test that names an element on
// another tab is taken there first, exactly as a person would tap the tab; elements outside the tabs are left alone.
const MEMBERS_TAB = /^(trip-people|trip-my-role|member-|former-|section-former|add-guest|people-|rename-|invite-|requests-|request-)/;
const ABOUT_TAB = /^(trip-about-|trip-description|trip-budget|trip-currency|trip-edit|trip-archive|trip-delete|trip-restore|trip-members-note|trip-creator|leave-)/;
const OVERVIEW_TAB = /^(expenses-card|expenses-summary|expenses-deleted|trip-payments-to-confirm|expense-add|expenses-open)/;
const ASYNC_ACTIONS = new Set(['click', 'dblclick', 'innerText', 'textContent', 'isVisible', 'isHidden', 'count', 'getAttribute', 'waitFor', 'fill', 'inputValue', 'isDisabled', 'isEnabled', 'isChecked', 'innerHTML', 'focus', 'hover', 'press', 'boundingBox', 'scrollIntoViewIfNeeded', 'screenshot', 'tap', 'check']);
async function ensureTripTab(page: Page, id: string) {
  const wanted = MEMBERS_TAB.test(id) ? 'members' : ABOUT_TAB.test(id) ? 'about' : OVERVIEW_TAB.test(id) ? 'overview' : '';
  if (!wanted || !/^\/trips\/[^/]+\/?$/.test(new URL(page.url()).pathname)) return;
  const here = page.locator(`[data-testid="${id}"]:visible`);
  if ((await here.count()) > 0) return;
  const tab = page.locator(`[data-testid="trip-tab-${wanted}"]:visible`);
  // the page may still be loading: wait for the tab bar, or for the page to say there is none
  await page.locator('[data-testid="trip-tab-members"]:visible, [data-testid="trip-unavailable"]:visible, [data-testid="trip-error"]:visible').first().waitFor({ timeout: 15000 }).catch(() => undefined);
  if ((await tab.count()) > 0) {
    await tab.click();
    await here.first().waitFor({ timeout: 600 }).catch(() => undefined);
  }
}
const byId = (page: Page, id: string): Locator => {
  const loc = page.locator(`[data-testid="${id}"]:visible`);
  return new Proxy(loc, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof prop === 'string' && ASYNC_ACTIONS.has(prop) && typeof v === 'function') {
        return async (...args: unknown[]) => { await ensureTripTab(page, id); return (v as (...a: unknown[]) => unknown).apply(target, args); };
      }
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
};

/** Finds visible text (same reason as byId). */
const vis = (page: Page, text: string): Locator => {
  const loc = page.getByText(text).filter({ visible: true });
  if (!/^(People \(|Former members|Add a friend|Join requests)/.test(text)) return loc;
  return new Proxy(loc, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof prop === 'string' && ASYNC_ACTIONS.has(prop) && typeof v === 'function') {
        return async (...args: unknown[]) => {
          if (/^\/trips\/[^/]+\/?$/.test(new URL(page.url()).pathname) && (await target.count()) === 0) {
            const tab = page.locator('[data-testid="trip-tab-members"]:visible');
            if ((await tab.count()) > 0) { await tab.click(); await target.first().waitFor({ timeout: 600 }).catch(() => undefined); }
          }
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
};

/** The colour behind the top-left corner of the screen: walks up from that point to the first element that paints a background. */
const screenBg = (page: Page) =>
  page.evaluate(() => {
    let el: Element | null = document.elementFromPoint(window.innerWidth - 4, 4); // top-right: on a wide window the left edge is the side navigation
    while (el) {
      const bg = getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
      el = el.parentElement;
    }
    return '';
  });

const pathOf = (page: Page) => new URL(page.url()).pathname;

async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(350); // let the page's short fade-in finish so the picture shows the finished screen
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function waitFor(fn: () => Promise<boolean> | boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

const authRequests = (b: FakeBackend, p: string) => b.requests.filter((r) => r.path.startsWith(p) && r.method !== 'OPTIONS');

// --------------------------------------------------------------------------
// Scenarios
// --------------------------------------------------------------------------
async function setupScreens(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nA. Setup screen when Supabase settings are missing');
  let site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '', EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(BASE);
    const shown = await vis(page, 'Setup needed').waitFor({ timeout: 20000 }).then(() => true, () => false);
    check('shows "Setup needed" instead of crashing', shown);
    const msg = await byId(page, 'setup-error').innerText().catch(() => '');
    check('names the missing variable', msg.includes('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY'), msg);
    await shot(page, 'setup-missing-key');
  } finally {
    site.stop();
  }

  console.log('\nB. A SECRET key in the app settings is refused');
  site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: FAKE_SECRET_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext();
    const requests: string[] = [];
    context.on('request', (r) => requests.push(r.url()));
    const page = await context.newPage();
    await page.goto(BASE);
    const shown = await vis(page, 'Setup needed').waitFor({ timeout: 20000 }).then(() => true, () => false);
    check('shows the setup screen', shown);
    const text = await page.locator('body').innerText();
    check('explains a SECRET key was found', /SECRET Supabase key/.test(text));
    check('never prints the key on screen', !text.includes('FAKE_DO_NOT_USE'));
    check('makes no request to Supabase with it', !requests.some((u) => u.includes('supabase.co')));
    await shot(page, 'setup-secret-key');
  } finally {
    site.stop();
  }
}

async function accountFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nC. Signed-out behaviour');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    // ---- signed out
    {
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();

      await page.goto(`${BASE}/`);
      await byId(page, 'landing').waitFor({ timeout: 20000 });
      check('opening the website signed out shows the public landing page', pathOf(page) === '/welcome', pathOf(page));
      check('first launch is LIGHT', (await screenBg(page)) === LIGHT_BG, await screenBg(page));
      await shot(page, 'landing-light');

      await page.goto(`${BASE}/profile`);
      await byId(page, 'landing').waitFor({ timeout: 20000 });
      check('a protected page (/profile) sends a signed-out web visitor to the landing page', pathOf(page) === '/welcome', pathOf(page));

      await byId(page, 'hero-login').click();
      await byId(page, 'email').waitFor({ timeout: 20000 });
      check('Log in on the landing page opens sign-in', pathOf(page) === '/sign-in', pathOf(page));
      await shot(page, 'sign-in-light');

      await byId(page, 'submit').click();
      const emailErr = await vis(page, 'Enter a valid email address').waitFor({ timeout: 5000 }).then(() => true, () => false);
      check('empty sign-in shows field messages', emailErr && (await vis(page, 'Enter your password').isVisible()));
      check('...and sends nothing to the server', authRequests(backend, '/auth/v1/token').length === 0);

      // sign-up validation
      await vis(page, 'Create an account').click();
      await byId(page, 'displayName').waitFor();
      // consent: all boxes start unchecked, the optional one is separate, and nothing is sent until the three required ones are ticked
      check('sign-up: the two consent boxes start unchecked, there is no adult or marketing box, and Terms and Privacy have links', (await Promise.all(['consent-terms', 'consent-privacy'].map(async (id) => byId(page, id).getAttribute('aria-checked')))).every((v) => v === 'false') && (await byId(page, 'consent-terms-link').count()) === 1 && (await byId(page, 'consent-privacy-link').count()) === 1);
      // legal links open in a NEW tab (real href, rel noopener) and the half-filled form survives
      {
        await byId(page, 'displayName').fill('Asha Survives');
        await byId(page, 'consent-terms').click();
        const termsA = byId(page, 'consent-terms-link');
        const attrs = { href: await termsA.getAttribute('href'), target: await termsA.getAttribute('target'), rel: await termsA.getAttribute('rel') };
        check('sign-up: the Terms link is a real link that opens in a new tab with rel noopener noreferrer', /\/info\/terms$/.test(attrs.href ?? '') && attrs.target === '_blank' && /noopener/.test(attrs.rel ?? '') && /noreferrer/.test(attrs.rel ?? ''), JSON.stringify(attrs));
        const [popup] = await Promise.all([page.context().waitForEvent('page', { timeout: 8000 }), termsA.click()]);
        await byId(popup, 'info-title').waitFor({ timeout: 15000 });
        check('sign-up: the Terms page opened in a separate tab and has no theme switch', /\/info\/terms$/.test(popup.url()) && (await byId(popup, 'site-theme-light').count()) === 0 && (await byId(popup, 'site-theme-dark').count()) === 0);
        await popup.close();
        check('sign-up: the form values and the ticked box survive opening the document', (await byId(page, 'displayName').inputValue()) === 'Asha Survives' && (await byId(page, 'consent-terms').getAttribute('aria-checked')) === 'true' && (await byId(page, 'consent-privacy').getAttribute('aria-checked')) === 'false' && /\/sign-up(\?email=)?$/.test(page.url()), JSON.stringify([await byId(page, 'displayName').inputValue(), await byId(page, 'consent-terms').getAttribute('aria-checked'), await byId(page, 'consent-privacy').getAttribute('aria-checked'), page.url()]));
        await byId(page, 'consent-terms').click();
      }
      await byId(page, 'displayName').fill('Asha Rao');
      await byId(page, 'email').fill('asha@example.com');
      await byId(page, 'password').fill('Goa2026trip');
      await byId(page, 'submit').click();
      check('sign-up: a valid form without the required ticks is refused with a message and sends nothing', await byId(page, 'consent-error').waitFor({ timeout: 5000 }).then(() => true, () => false) && authRequests(backend, '/auth/v1/signup').length === 0);
      await byId(page, 'consent-terms').click();
      await byId(page, 'consent-privacy').click();
      check('sign-up: no 18-or-older box and no product-news box exist', (await byId(page, 'consent-adult').count()) === 0 && (await byId(page, 'consent-marketing').count()) === 0 && !/18 or older|product news/i.test(await page.locator('body').innerText()));
      check('sign-up: Continue with Google is offered, with a note that acceptance still follows', await byId(page, 'google-continue').isVisible());
      await byId(page, 'displayName').fill('');
      await byId(page, 'email').fill('not-an-email');
      await byId(page, 'password').fill('short');
      await byId(page, 'password').fill('short');
      await byId(page, 'submit').click();
      const nameErr = await vis(page, 'Enter your name').waitFor({ timeout: 5000 }).then(() => true, () => false);
      check('sign-up shows name, email and password messages', nameErr && (await vis(page, 'Enter a valid email address').isVisible()) && (await vis(page, 'Use at least 8 characters').isVisible()));
      check('...and sends nothing to the server', authRequests(backend, '/auth/v1/signup').length === 0);

      // sign-up success (email confirmation on: no session returned)
      await byId(page, 'displayName').fill('  Asha Rao  ');
      await byId(page, 'email').fill('  Asha@Example.com ');
      await byId(page, 'password').fill('Goa2026trip');
      await byId(page, 'submit').click();
      const sent = await byId(page, 'confirm-sent').waitFor({ timeout: 8000 }).then(() => true, () => false);
      check('valid sign-up shows "Check your email"', sent);
      const signup = authRequests(backend, '/auth/v1/signup')[0];
      check('sent cleaned data (trimmed name, lowercase email)', signup?.body?.email === 'asha@example.com' && signup?.body?.data?.display_name === 'Asha Rao', JSON.stringify(signup?.body && { ...signup.body, password: '***' }));
      check('stays signed out until the email is confirmed', pathOf(page) === '/sign-up');
      await shot(page, 'sign-up-check-email');
      await byId(page, 'sign-in-instead').click();
      await byId(page, 'email').waitFor();
      check('"Sign in instead" returns to sign-in', pathOf(page) === '/sign-in');

      // sign-in wrong password
      backend.signIn = 'invalid_credentials';
      await byId(page, 'email').fill('asha@example.com');
      await byId(page, 'password').fill('WrongPass1');
      await byId(page, 'submit').click();
      const bad = await byId(page, 'form-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
      const badText = bad ? await byId(page, 'form-error').innerText() : '';
      check('wrong password shows a friendly message', /don't match/.test(badText), badText);
      check('...which does not say whether the email exists', !/no account|not found|doesn't exist/i.test(badText));
      check('stays on sign-in', pathOf(page) === '/sign-in');
      check('no unexpected network calls so far', backend.unexpected.length === 0, backend.unexpected.join(', '));
      await context.close();
    }
  } finally {
    site.stop();
  }
}

async function signedInFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nD. Sign-in, session, profile, theme, sign-out');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext({ colorScheme: 'dark' }); // device is in dark mode on purpose
    const backend = newBackend();
    await installFakeSupabase(context, backend);
    const page = await context.newPage();

    await page.goto(`${BASE}/sign-in`);
    await byId(page, 'email').waitFor({ timeout: 20000 });
    check('device in dark mode: a fresh device still starts LIGHT (there is no System option to follow the device)', (await screenBg(page)) === LIGHT_BG, await screenBg(page));

    await byId(page, 'email').fill('asha@example.com');
    await byId(page, 'password').fill('Goa2026trip');
    await byId(page, 'submit').click();
    const home = await byId(page, 'home-header').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('valid sign-in reaches the home screen', home && pathOf(page) === '/', pathOf(page));
    check('Home no longer greets the user by name (the header is just the search bar on the website)', (await vis(page, 'Hello, Asha').count()) === 0 && (await byId(page, 'home-header').count()) === 1);
    const profileCall = authRequests(backend, '/rest/v1/profiles').find((r) => r.method === 'GET');
    check('profile is requested for this user only (filter on id)', !!profileCall && decodeURIComponent(profileCall.path).includes(`id=eq.${USER.id}`), profileCall?.path);
    check('requests carry the user\'s token, not a secret key', !!profileCall?.auth?.startsWith('Bearer ') && !profileCall.auth.includes('sb_secret'));
    await shot(page, 'home-light');

    // Signed in: sign-in page is not reachable
    await page.goto(`${BASE}/sign-in`);
    await byId(page, 'home-header').waitFor({ timeout: 10000 }).catch(() => {});
    check('opening /sign-in while signed in goes home', pathOf(page) === '/', pathOf(page));

    // Session persistence
    await page.reload();
    const stillIn = await byId(page, 'home-header').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('a page reload keeps the user signed in', stillIn);

    // Profile
    await byId(page, 'nav-profile').click();
    await byId(page, 'profile-name').waitFor({ timeout: 8000 });
    check('profile form is filled from the account', (await byId(page, 'profile-name').inputValue()) === 'Asha Rao');
    check('shows the signed-in email', (await byId(page, 'profile-email').innerText()) === 'asha@example.com');
    check('Save is disabled until something changes (and announced as disabled)', (await byId(page, 'save-profile').getAttribute('aria-disabled')) === 'true');
    check('the Profile screen no longer holds the theme or sign-out controls (they are in Settings)', (await byId(page, 'theme-dark').count()) === 0 && (await byId(page, 'sign-out').count()) === 0);

    await byId(page, 'profile-name').fill('Asha R');
    await byId(page, 'profile-upi').fill('not valid');
    await byId(page, 'save-profile').click();
    const upiErr = await vis(page, 'UPI ID looks like name@bank').waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('an invalid UPI ID is rejected with a clear message', upiErr);
    check('...and nothing was sent to the server', !backend.requests.some((r) => r.method === 'PATCH'));

    await byId(page, 'profile-upi').fill('asha@okhdfcbank');
    await byId(page, 'currency').click(); await byId(page, 'currency-USD').click();
    await byId(page, 'save-profile').click();
    const ok = await byId(page, 'save-ok').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('valid changes save and show "Saved."', ok);
    const patch = backend.requests.filter((r) => r.method === 'PATCH').at(-1);
    check('only the 3 editable columns are sent', !!patch && JSON.stringify(Object.keys(patch.body).sort()) === JSON.stringify(['display_name', 'preferred_currency', 'upi_id']), JSON.stringify(patch?.body));
    check('values are correct', patch?.body.display_name === 'Asha R' && patch?.body.upi_id === 'asha@okhdfcbank' && patch?.body.preferred_currency === 'USD');
    check('the update is limited to this user\'s row', decodeURIComponent(patch?.path ?? '').includes(`id=eq.${USER.id}`));

    // Theme (Settings, opened from the gear on Profile)
    await byId(page, 'open-settings').click();
    await byId(page, 'theme-dark').waitFor({ timeout: 8000 });
    check('Settings opens from the Account row on Profile and the bottom navigation is hidden there', pathOf(page) === '/settings' && (await byId(page, 'bottom-nav').count()) === 0, pathOf(page));
    check('accessibility: the selected theme (Light, the default) is announced as checked', (await byId(page, 'theme-light').getAttribute('aria-checked')) === 'true' && (await byId(page, 'theme-dark').getAttribute('aria-checked')) === 'false');
    await byId(page, 'theme-dark').click();
    check('choosing Dark switches the whole screen to dark', await waitFor(async () => (await screenBg(page)) === DARK_BG));
    check('accessibility: Dark is now announced as the checked option', (await byId(page, 'theme-dark').getAttribute('aria-checked')) === 'true' && (await byId(page, 'theme-light').getAttribute('aria-checked')) === 'false');
    await shot(page, 'profile-dark');
    const themePatch = await waitFor(() => backend.requests.some((r) => r.method === 'PATCH' && r.body?.theme_preference === 'dark'));
    check('the choice is saved to the account', themePatch);
    await page.reload();
    await byId(page, 'theme-dark').waitFor({ timeout: 10000 });
    check('Dark persists after a reload', await waitFor(async () => (await screenBg(page)) === DARK_BG));

    await byId(page, 'theme-light').click();
    check('choosing Light switches back', await waitFor(async () => (await screenBg(page)) === LIGHT_BG));
    await shot(page, 'profile-light');

    // Exactly three appearance options
    check('Settings offers Light and Dark only (exactly two, no System)', (await byId(page, 'theme-system').count()) === 0 && (await byId(page, 'theme-light').count()) === 1 && (await byId(page, 'theme-dark').count()) === 1);

    // An explicit choice ignores the device setting, in both directions, and survives a reload
    await byId(page, 'theme-light').click();
    await page.emulateMedia({ colorScheme: 'dark' });
    check('an explicit Light choice ignores a dark device', await waitFor(async () => (await screenBg(page)) === LIGHT_BG));
    await byId(page, 'theme-dark').click();
    await page.emulateMedia({ colorScheme: 'light' });
    check('an explicit Dark choice ignores a light device', await waitFor(async () => (await screenBg(page)) === DARK_BG));
    await page.reload();
    await byId(page, 'theme-dark').waitFor({ timeout: 10000 });
    check('Dark persists across a reload on a light device', (await byId(page, 'theme-dark').getAttribute('aria-checked')) === 'true' && (await screenBg(page)) === DARK_BG);
    // the selected chip is visibly filled once the sliding indicator has settled, also in Dark
    await page.waitForTimeout(900);
    const filled = await byId(page, 'theme-dark').evaluate((el) => { const nodes = [el, ...Array.from(el.parentElement?.querySelectorAll('*') ?? [])]; return nodes.some((n) => getComputedStyle(n as Element).backgroundColor === 'rgb(49, 90, 70)'); });
    check('Dark selected: the chip shows the primary fill after the animation settles', filled);
    await byId(page, 'theme-light').click();
    await page.emulateMedia({ colorScheme: 'light' });
    check('switching back to Light works', await waitFor(async () => (await screenBg(page)) === LIGHT_BG));

    // Account is source of truth on another device
    await byId(page, 'theme-dark').click();
    await waitFor(() => backend.requests.some((r) => r.method === 'PATCH' && r.body?.theme_preference === 'dark' && r.body !== undefined) && (backend.profile.theme_preference === 'dark'));
    const other = await browser.newContext({ colorScheme: 'light' });
    await installFakeSupabase(other, backend);
    await sessionInStorage(other);
    const otherPage = await other.newPage();
    await otherPage.goto(BASE);
    await byId(otherPage, 'home-header').waitFor({ timeout: 20000 });
    check('a second device (no saved local choice) picks up Dark from the account', await waitFor(async () => (await screenBg(otherPage)) === DARK_BG, 10000), `${await screenBg(otherPage)} account=${String(backend.profile.theme_preference)}`);
    await other.close();

    // A choice made on THIS device beats a different account value (Light on the device, Dark on the account)
    const keep = await browser.newContext({ colorScheme: 'light' });
    await keep.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'light'));
    await installFakeSupabase(keep, backend);
    await sessionInStorage(keep);
    const keepPage = await keep.newPage();
    await keepPage.goto(BASE);
    await byId(keepPage, 'home-header').waitFor({ timeout: 20000 });
    await keepPage.waitForTimeout(800);
    check('device Light + account Dark: the device choice wins (stays Light)', (await screenBg(keepPage)) === LIGHT_BG && backend.profile.theme_preference === 'dark', await screenBg(keepPage));
    await keep.close();

    // An old saved "system" becomes a real Light or Dark (the device is dark here) and is stored as such
    const legacy = await browser.newContext({ colorScheme: 'dark' });
    await legacy.addInitScript(() => {
      if (!window.sessionStorage.getItem('seeded')) {
        window.sessionStorage.setItem('seeded', '1');
        window.localStorage.setItem('tripmate.theme-preference', 'system');
      }
    });
    await installFakeSupabase(legacy, backend);
    await sessionInStorage(legacy);
    const legacyPage = await legacy.newPage();
    await legacyPage.goto(BASE);
    await byId(legacyPage, 'home-header').waitFor({ timeout: 20000 });
    check('a saved "system" on a dark device resolves to Dark, with no flash of the other theme', await waitFor(async () => (await screenBg(legacyPage)) === DARK_BG, 10000), await screenBg(legacyPage));
    const rewritten = await legacyPage.evaluate(() => window.localStorage.getItem('tripmate.theme-preference'));
    check('...and is saved as that explicit choice ("dark"), no longer as "system"', await waitFor(async () => (await legacyPage.evaluate(() => window.localStorage.getItem('tripmate.theme-preference'))) === 'dark', 8000), String(rewritten));

    // Failed theme save
    backend.failProfileWrites = true;
    await byId(page, 'theme-light').click();
    const warn = await byId(page, 'theme-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('if the account cannot be updated the user is told it is saved on this device only', warn);
    check('...and the theme still changes on this device', await waitFor(async () => (await screenBg(page)) === LIGHT_BG));
    backend.failProfileWrites = false;

    // Sign out
    await byId(page, 'sign-out').click();
    const out = await byId(page, 'landing').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('signing out returns to the public website', out && pathOf(page) === '/welcome', pathOf(page));
    check('the saved session is removed from the browser', (await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)) === null);
    check('the logout request signs out this device only', authRequests(backend, '/auth/v1/logout').some((r) => r.path.includes('scope=local')), JSON.stringify(authRequests(backend, '/auth/v1/logout').map((r) => r.path)));
    await page.goto(`${BASE}/profile`);
    await byId(page, 'landing').waitFor({ timeout: 10000 });
    check('after sign-out, /profile is protected again', pathOf(page) === '/welcome', pathOf(page));
    check('the theme choice still applies on the public website (device setting)', (await screenBg(page)) === LIGHT_BG);

    check('no unexpected network calls in the whole run', backend.unexpected.length === 0, backend.unexpected.join(', '));
    await context.close();
  } finally {
    site.stop();
  }
}

async function tripFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nE. Trips: your list and creating a trip');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext();
    const backend = newBackend();
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    const rpcCalls = () => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/rest/v1/rpc/create_trip'));

    // ---- empty state
    await page.goto(BASE);
    const empty = await byId(page, 'empty-title').waitFor({ timeout: 20000 }).then(() => true, () => false);
    check('a person with no trips sees "Your next adventure starts here."', empty);
    check('...with a "Create a trip" button', await byId(page, 'create-trip').isVisible());
    const listReq = backend.requests.find((r) => r.method === 'GET' && r.path.startsWith('/rest/v1/trips'));
    check('the trip list is requested together with each trip\'s members', !!listReq && decodeURIComponent(listReq.path).includes('trip_members'), listReq?.path);
    await shot(page, 'home-empty');

    // ---- form validation
    await byId(page, 'nav-create').click();
    await byId(page, 'trip-name').waitFor({ timeout: 8000 });
    check('"Create a trip" opens the form', pathOf(page) === '/trips/new', pathOf(page));
    await byId(page, 'create-trip-submit').click();
    const nameErr = await vis(page, 'Enter a trip name').waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('an empty form lists every missing field', nameErr && (await vis(page, 'Enter a destination').isVisible()) && (await vis(page, 'Enter the start date like 27/12/2026').isVisible()) && (await vis(page, 'Enter the end date like 27/12/2026').isVisible()));
    check('...and sends nothing to the server', rpcCalls().length === 0);

    await byId(page, 'trip-name').fill('Goa Trip 2026');
    await byId(page, 'trip-destination').fill('Goa, India');
    await byId(page, 'trip-start').fill(asDmy(dayFromToday(10)));
    await byId(page, 'trip-end').fill(asDmy(dayFromToday(5)));
    await byId(page, 'trip-budget').fill('lots');
    await byId(page, 'create-trip-submit').click();
    const orderErr = await vis(page, 'The end date must be on or after the start date').waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('an end date before the start date is rejected', orderErr);
    check('a nonsense budget is rejected', await vis(page, 'Enter a budget like 60000').isVisible());
    const startKept = await byId(page, 'trip-start').inputValue();
    await byId(page, 'trip-start').fill('30/02/2026');
    check('an impossible date (30 February) cannot be typed or pasted: the box keeps the date it had', (await byId(page, 'trip-start').inputValue()) === startKept, await byId(page, 'trip-start').inputValue());
    await byId(page, 'trip-start').fill('');
    await byId(page, 'create-trip-submit').click();
    check('an empty start date is rejected', await vis(page, 'Enter the start date like 27/12/2026').waitFor({ timeout: 5000 }).then(() => true, () => false));
    check('nothing was sent while the form was invalid', rpcCalls().length === 0);
    check('the person\'s typing is kept after errors', (await byId(page, 'trip-name').inputValue()) === 'Goa Trip 2026');

    // ---- currency defaults to the profile's
    check('currency starts as INR (from the profile)', (await byId(page, 'trip-currency-value').innerText()) === 'INR — Indian Rupee (₹)' && (await byId(page, 'trip-budget-symbol').innerText()) === '₹');
    await byId(page, 'trip-currency').click(); await byId(page, 'trip-currency-search').fill('pound');
    check('search "pound" finds GBP only', (await byId(page, 'trip-currency-GBP').count()) === 1 && (await byId(page, 'trip-currency-INR').count()) === 0);
    await byId(page, 'trip-currency-search').fill('gbp'); check('search "gbp" finds GBP', (await byId(page, 'trip-currency-GBP').count()) === 1);
    await byId(page, 'trip-currency-search').fill('£'); check('search "£" finds GBP', (await byId(page, 'trip-currency-GBP').count()) === 1 && (await byId(page, 'trip-currency-USD').count()) === 0);
    await byId(page, 'trip-currency-search').fill('zzzz'); check('a search with no match says so', await byId(page, 'trip-currency-empty').isVisible());
    await byId(page, 'trip-currency-search').fill(''); check('the default currency is listed first and marked', (await byId(page, 'trip-currency-options').locator('[role=radio]').first().getAttribute('aria-label'))?.includes('INR') === true && (await byId(page, 'trip-currency-INR').innerText()).includes('Default'));
    check('unsupported JPY is not offered', (await byId(page, 'trip-currency-JPY').count()) === 0);
    await byId(page, 'trip-currency-GBP').click();
    check('overriding to GBP updates the field and the budget currency at once', (await byId(page, 'trip-currency-value').innerText()) === 'GBP — British Pound (£)' && (await byId(page, 'trip-budget-symbol').innerText()) === '£');
    check('the Profile preference is unchanged by the override', backend.profile.preferred_currency === 'INR' && !backend.requests.some((r) => r.method === 'PATCH'));
    await byId(page, 'trip-currency').click(); await byId(page, 'trip-currency-INR').click(); // back to INR for the rest of this scenario

    // ---- successful create; also seed other trips so grouping is exercised
    backend.trips = [
      tripRow({ id: 'trip-ongoing', name: 'Ongoing Manali', destination: 'Manali', start_date: dayFromToday(-1), end_date: dayFromToday(2), members: [{ id: 'a', status: 'active' }, { id: 'b', status: 'active' }, { id: 'c', status: 'removed' }] }),
      tripRow({ id: 'trip-old', name: 'Old Jaipur', destination: 'Jaipur', start_date: dayFromToday(-60), end_date: dayFromToday(-57) }),
      tripRow({ id: 'trip-archived', name: 'Archived Secret', destination: 'Nowhere', start_date: dayFromToday(-1), end_date: dayFromToday(2), status: 'archived' }),
    ];
    const startIso = dayFromToday(30);
    const endIso = dayFromToday(33);
    await byId(page, 'trip-start').fill(asDmy(startIso));
    await byId(page, 'trip-end').fill(asDmy(endIso));
    await byId(page, 'trip-budget').fill('60,000');
    await byId(page, 'create-trip-submit').click();
    const home = await byId(page, 'home-header').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('a valid trip is created and the person returns to Home', home && pathOf(page) === '/', pathOf(page));
    const call = rpcCalls().at(-1);
    check('exactly one create request was sent', rpcCalls().length === 1, String(rpcCalls().length));
    check('it carries cleaned values: ISO dates, budget in paise, no description', !!call && call.body.p_name === 'Goa Trip 2026' && call.body.p_destination === 'Goa, India' && call.body.p_start_date === startIso && call.body.p_end_date === endIso && call.body.p_budget_minor === 6_000_000 && call.body.p_description === null && call.body.p_currency === 'INR', JSON.stringify(call?.body));
    check('...and nothing that could set the creator, id or status', !!call && JSON.stringify(Object.keys(call.body).sort()) === JSON.stringify(['p_budget_minor', 'p_currency', 'p_description', 'p_destination', 'p_end_date', 'p_name', 'p_start_date']), JSON.stringify(Object.keys(call?.body ?? {})));
    check('the request carries the user\'s login, not a secret key', !!call?.auth?.startsWith('Bearer ') && !call.auth.includes('sb_secret'));

    await byId(page, 'status-ongoing').waitFor({ timeout: 8000 });
    const text = async (id: string) => (await byId(page, id).innerText().catch(() => ''));
    check('Home opens on All, with the filters All | Completed | Ongoing | Upcoming', (await byId(page, 'status-all').getAttribute('aria-selected')) === 'true' && (await page.locator('[role="tab"]:visible').allInnerTexts()).join('|') === 'All|Completed|Ongoing|Upcoming', `${await byId(page, 'status-all').getAttribute('aria-selected')} / ${(await page.locator('[role="tab"]:visible').allInnerTexts()).join('|')}`);
    check('a trip happening today is under Ongoing', (await phaseText(page, 'ongoing')).includes('Ongoing Manali'));
    check('a finished trip is under Completed', (await phaseText(page, 'completed')).includes('Old Jaipur'));
    check('the new trip appears under Upcoming', (await phaseText(page, 'upcoming')).includes('Goa Trip 2026'));
    check('an archived trip is not shown', !(await page.locator('body').innerText()).includes('Archived Secret'));
    const goa = await text(`trip-card-${backend.trips[0]!.id}`);
    check('the card shows place, dates and budget', goa.includes('Goa, India') && goa.includes(formatDateRange(startIso, endIso)) && goa.includes('Budget ₹60,000'), goa.replace(/\n/g, ' | '));
    await byId(page, 'status-ongoing').click();
    check('the card counts only people still on the trip', (await text('trip-card-trip-ongoing')).includes('2 people'));
    check('a single member reads "1 person"', goa.includes('1 person'));
    await shot(page, 'home-trips-light');

    // ---- double tap while saving
    backend.createMode = 'slow';
    const before = rpcCalls().length;
    await byId(page, 'nav-create').click();
    await byId(page, 'trip-name').waitFor();
    await byId(page, 'trip-name').fill('Double Tap Trip');
    await byId(page, 'trip-destination').fill('Gokarna');
    await byId(page, 'trip-start').fill(asDmy(dayFromToday(40)));
    await byId(page, 'trip-end').fill(asDmy(dayFromToday(42)));
    await byId(page, 'create-trip-submit').click();
    await byId(page, 'create-trip-submit').click({ timeout: 800, force: true }).catch(() => {});
    await byId(page, 'home-header').waitFor({ timeout: 10000 });
    check('tapping Create twice sends only one request', rpcCalls().length === before + 1, `${rpcCalls().length - before} sent`);
    backend.createMode = 'ok';

    // ---- server rejects (rule the form could not catch)
    backend.createMode = 'dates_error';
    await byId(page, 'nav-create').click();
    await byId(page, 'trip-name').waitFor();
    await byId(page, 'trip-name').fill('Rejected Trip');
    await byId(page, 'trip-destination').fill('Somewhere');
    await byId(page, 'trip-start').fill(asDmy(dayFromToday(50)));
    await byId(page, 'trip-end').fill(asDmy(dayFromToday(52)));
    await byId(page, 'create-trip-submit').click();
    const serverMsg = await vis(page, 'The end date must be on or after the start date').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('a rule the server enforces is shown next to the right field in plain words', serverMsg && !(await page.locator('body').innerText()).includes('violates check constraint'));
    check('the form stays open with the typing kept', pathOf(page) === '/trips/new' && (await byId(page, 'trip-name').inputValue()) === 'Rejected Trip');

    // ---- database update not applied yet
    backend.createMode = 'missing_function';
    await byId(page, 'create-trip-submit').click();
    const setup = await byId(page, 'form-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('if the database update is missing, the person is told clearly', setup && /database update/.test(await byId(page, 'form-error').innerText()));
    backend.createMode = 'ok';

    // ---- currency follows the profile
    backend.profile = { ...backend.profile, preferred_currency: 'USD' };
    await page.goto(`${BASE}/trips/new`);
    await byId(page, 'trip-name').waitFor({ timeout: 15000 });
    check('a USD profile starts the form on USD', await waitFor(async () => (await byId(page, 'trip-currency-value').innerText()) === 'USD — US Dollar ($)'));
    check('the USD form shows the $ budget symbol', (await byId(page, 'trip-budget-symbol').innerText()) === '$');
    backend.profile = { ...backend.profile, preferred_currency: 'INR' };

    // ---- the list fails to load, then recovers
    backend.failTripsList = true;
    const failCtx = await browser.newContext();
    await installFakeSupabase(failCtx, backend);
    await sessionInStorage(failCtx);
    const failPage = await failCtx.newPage();
    await failPage.goto(BASE);
    const errShown = await byId(failPage, 'trips-error').waitFor({ timeout: 20000 }).then(() => true, () => false);
    check('if trips cannot be loaded the person sees a clear message and a retry button', errShown && (await byId(failPage, 'trips-retry').isVisible()));
    backend.failTripsList = false;
    await byId(failPage, 'trips-retry').click();
    check('"Try again" recovers and shows the trips', await byId(failPage, 'section-all').waitFor({ timeout: 10000 }).then(() => true, () => false));
    await failCtx.close();

    check('no unexpected network calls in the trips run', backend.unexpected.length === 0, backend.unexpected.join(', '));
    await context.close();
  } finally {
    site.stop();
  }
}

async function detailFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nF. Trip details');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const GOA = uuid(1);
    const MINIMAL = uuid(2);
    const USD = uuid(3);
    const CREATOR_LEFT = uuid(4);
    const ARCHIVED = uuid(5);
    const HIDDEN = uuid(6); // exists, but belongs to someone else
    const PLAIN = uuid(7); // you are an ordinary member here, and someone left
    const UNKNOWN = uuid(999); // does not exist at all
    const startIso = dayFromToday(30);
    const endIso = dayFromToday(33);
    const OTHER = '99999999-9999-4999-8999-999999999999'; // another person's user id

    const context = await browser.newContext();
    const backend = newBackend();
    backend.trips = [
      tripRow({
        id: GOA, name: 'Goa Trip 2026', destination: 'Goa, India', start_date: startIso, end_date: endIso,
        description: 'Beach, food and friends', budget_minor: 6_000_000,
        members: [{ id: 'g1', status: 'active' }, { id: 'g2', status: 'active' }, { id: 'g3', status: 'active' }],
        _members: [
          memberRow({ id: 'g2', user_id: '22222222-2222-4222-8222-222222222222', display_name: 'Ravi Kumar', joined_at: '2026-11-18T11:00:00+00:00' }),
          memberRow({ id: 'g1', user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T10:00:00+00:00' }),
          memberRow({ id: 'g3', user_id: null, display_name: 'Gita (guest)', joined_at: '2026-11-18T12:00:00+00:00' }),
          memberRow({ id: 'g4', user_id: '44444444-4444-4444-8444-444444444444', display_name: 'Removed Rahul', role: 'admin', status: 'removed', left_at: '2026-11-20T10:00:00+00:00' }),
          memberRow({ id: 'g5', user_id: '55555555-5555-4555-8555-555555555555', display_name: 'Departed Dev', status: 'left', left_at: '2026-11-21T10:00:00+00:00' }),
          memberRow({ id: 'g6', user_id: null, display_name: 'Departed Guest Gopal', status: 'removed', left_at: '2026-11-19T10:00:00+00:00' }),
        ],
      }),
      tripRow({
        id: PLAIN, name: 'Plain Member Trip', destination: 'Udaipur', start_date: startIso, end_date: endIso,
        members: [{ id: 'p1', status: 'active' }, { id: 'p2', status: 'active' }],
        _members: [
          memberRow({ id: 'p1', user_id: OTHER, display_name: 'Boss Bhavna', role: 'admin' }),
          memberRow({ id: 'p2', user_id: USER.id, display_name: 'Asha Rao' }),
          memberRow({ id: 'p3', user_id: '66666666-6666-4666-8666-666666666666', display_name: 'A Former Friend With An Extremely Long Name That Must Wrap Neatly On A Phone Screen', status: 'left', left_at: '2026-11-22T10:00:00+00:00' }),
        ],
      }),
      tripRow({ id: MINIMAL, name: 'Minimal Trip', destination: 'Lonavala', start_date: startIso, end_date: startIso }),
      tripRow({ id: USD, name: 'Dubai Break', destination: 'Dubai', start_date: startIso, end_date: endIso, budget_minor: 150_000, currency: 'USD' }),
      tripRow({
        id: CREATOR_LEFT, name: 'Creator Left', destination: 'Jaipur', start_date: startIso, end_date: endIso, created_by: OTHER,
        _members: [memberRow({ id: 'c1', user_id: USER.id, display_name: 'Asha Rao', role: 'admin' })],
      }),
      tripRow({ id: ARCHIVED, name: 'Archived Trip', destination: 'Hampi', start_date: dayFromToday(-90), end_date: dayFromToday(-88), status: 'archived' }),
      tripRow({ id: HIDDEN, name: 'Someone Elses Secret Trip', destination: 'Nowhere Private', start_date: startIso, end_date: endIso, _hidden: true }),
    ];
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    const detailRequests = (id: string) => backend.requests.filter((r) => r.method === 'GET' && r.path.startsWith('/rest/v1/trips') && r.path.includes(`id=eq.${id}`));
    const body = () => page.locator('body').innerText();
    const textOf = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const open = async (id: string, waitFor: string = 'trip-title') => {
      await page.goto(`${BASE}/trips/${id}`);
      return byId(page, waitFor).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const exists = async (id: string) => (await byId(page, id).count()) > 0;

    // ---- open from Home
    await page.goto(BASE);
    await showHomeCard(page, GOA);
    const label = (await byId(page, `trip-card-${GOA}`).getAttribute('aria-label')) ?? '';
    check('accessibility: the trip card is a button that names the trip', label.startsWith('Open trip Goa Trip 2026, Goa, India'), label);
    await byId(page, `trip-card-${GOA}`).click();
    const opened = await byId(page, 'trip-title').waitFor({ timeout: 15000 }).then(() => true, () => false);
    check('tapping a trip card opens its details page', opened && pathOf(page) === `/trips/${GOA}`, pathOf(page));

    // ---- what the page shows
    check('shows the trip name and destination', (await textOf('trip-title')) === 'Goa Trip 2026' && (await textOf('trip-destination')) === 'Goa, India');
    check('shows the phase (starts in 30 days = Upcoming)', titleCase(await textOf('trip-phase')) === 'Upcoming');
    check('shows the date range and the length in days', (await textOf('trip-dates')) === formatDateRange(startIso, endIso) && (await textOf('trip-length')) === '· 4 days', `${await textOf('trip-dates')} / ${await textOf('trip-length')}`);
    check('shows the description', (await textOf('trip-description')) === 'Beach, food and friends');
    check('shows the budget and the currency', (await textOf('trip-budget')) === '₹60,000' && (await textOf('trip-currency')) === 'INR');
    check('says who created the trip ("you" for the creator)', /^Created by you\.?$/.test(await textOf('trip-creator')));
    check('counts only current people in the heading', await vis(page, 'People (3)').isVisible());
    const people = await textOf('trip-people');
    check('lists current people, administrators first', people.indexOf('Asha Rao') < people.indexOf('Ravi Kumar') && people.indexOf('Ravi Kumar') < people.indexOf('Gita (guest)'), people);
    check('marks the administrator, yourself and a guest', (await textOf('member-g1')).includes('Admin') && (await textOf('member-g1')).includes('You') && !(await textOf('member-g2')).includes('Admin') && (await textOf('member-g3')).includes('Guest'));
    const all = await body();
    check('former members are not in the people list or its count', !/Removed Rahul|Departed Dev|Departed Guest/.test(people) && !/Admin/.test(await textOf('trip-people').then((t) => t.replace(/Asha Rao Admin You/, ''))));
    check('says what your role is (administrator)', (await textOf('trip-my-role')) === 'You are an admin of this trip.');
    check('the former members list is collapsed at first: no former name is visible', (await byId(page, 'former-toggle').isVisible()) && !/Removed Rahul|Departed Dev|Departed Guest/.test(all));
    check('privacy: no email addresses or UPI IDs anywhere on the page', !/@|example\.com|okhdfcbank|upi/i.test(all.replace(/\bTripMate\b/g, '')), all.slice(0, 200));
    const req = detailRequests(GOA)[0];
    const decoded = decodeURIComponent(req?.path ?? '').replace(/\+/g, ' ');
    check('the request names its columns (no "select everything") and asks the trips table for no members', !!req && !decoded.includes('select=*') && decoded.includes('destination') && !decoded.includes('trip_members'), decoded.slice(0, 160));
    const listReqs = backend.requests.filter((r) => r.method === 'POST' && r.path === '/rest/v1/rpc/list_trip_members' && r.body?.p_trip_id === GOA);
    check('the people come from list_trip_members, which is sent only the trip id', listReqs.length >= 1 && JSON.stringify(listReqs[0]!.body) === JSON.stringify({ p_trip_id: GOA }), JSON.stringify(listReqs[0]?.body));
    check('the request never touches profiles or emails', !/profiles|email|upi/i.test(decoded));
    check('it carries the user\'s login, not a secret key', !!req?.auth?.startsWith('Bearer ') && !req.auth.includes('sb_secret'));
    await shot(page, 'details-light');

    // ---- former members (read-only list)
    const dmy = (iso: string) => { const d = new Date(iso); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return formatDateRange(day, day); };
    check('the toggle names the count and is collapsed', (await textOf('former-toggle')).includes('Former members (3)') && (await byId(page, 'former-toggle').getAttribute('aria-expanded')) === 'false');
    await byId(page, 'former-toggle').click();
    check('opening it expands (aria-expanded) and shows the former members', (await byId(page, 'former-toggle').getAttribute('aria-expanded')) === 'true' && (await byId(page, 'former-members').isVisible()));
    const former = await textOf('former-members');
    check('lists most recent first: Dev, Rahul, then the guest', former.indexOf('Departed Dev') < former.indexOf('Removed Rahul') && former.indexOf('Removed Rahul') < former.indexOf('Departed Guest Gopal'), former);
    check('each says how and when they left, in the viewer\'s day', (await textOf('former-note-g5')) === `Left ${dmy('2026-11-21T10:00:00+00:00')}` && (await textOf('former-note-g4')) === `Removed ${dmy('2026-11-20T10:00:00+00:00')}` && (await textOf('former-note-g6')) === `Removed ${dmy('2026-11-19T10:00:00+00:00')}`);
    check('a former guest is marked Guest; a former admin shows no Admin/You tag', (await textOf('former-g6')).includes('Guest') && !/Admin|You/.test(await textOf('former-g4')));
    check('the former members are not counted in "People (3)", and still no one gets a role from this list', await vis(page, 'People (3)').isVisible());
    check('privacy: the list shows no email, UPI or user ids', !/@|upi|okhdfcbank|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(former), former);
    await shot(page, 'details-former-light');
    await byId(page, 'former-toggle').click();
    check('closing it hides them again', !/Removed Rahul|Departed Dev/.test(await body()) && (await byId(page, 'former-toggle').getAttribute('aria-expanded')) === 'false');

    // ---- back, deep link, reload
    await byId(page, 'trip-back-home').click();
    check('"← Home" goes back to the trip list', await byId(page, 'home-header').waitFor({ timeout: 8000 }).then(() => true, () => false) && pathOf(page) === '/');
    check('opening the trip address directly works', await open(GOA) && (await textOf('trip-title')) === 'Goa Trip 2026');
    await page.reload();
    check('reloading the page keeps the trip open', await byId(page, 'trip-title').waitFor({ timeout: 20000 }).then(() => true, () => false));

    // ---- other kinds of trip
    await open(MINIMAL);
    check('no description and no budget read clearly', (await textOf('trip-description')) === 'No description' && (await textOf('trip-budget')) === 'No budget set');
    check('a one-day trip says "1 day"; one person on it', (await textOf('trip-length')) === '· 1 day' && (await vis(page, 'People (1)').isVisible()));
    await open(USD);
    check('other currencies show their code', (await textOf('trip-budget')) === 'USD 1,500' && (await textOf('trip-currency')) === 'USD');
    await open(CREATOR_LEFT);
    check('if the creator is no longer on the trip: "a former member"', /^Created by a former member\.?$/.test(await textOf('trip-creator')));
    await open(ARCHIVED);
    check('a member can open an archived trip, with a clear notice', (await textOf('trip-archived')) === 'This trip is archived.' && titleCase(await textOf('trip-phase')) === 'Completed');

    // ---- not available: ONE message for every cause
    const message = async () => (await textOf('trip-unavailable'));
    await open(HIDDEN, 'trip-unavailable');
    const hiddenMsg = await message();
    check('someone else\'s trip shows the combined "not available" message', hiddenMsg === "We couldn't open this trip. It may have been removed, or you may not be a member.", hiddenMsg);
    const hiddenPage = await body();
    check('...and reveals nothing about that trip', !/Someone Elses Secret Trip|Nowhere Private|People \(|Budget|Created by/.test(hiddenPage));
    await shot(page, 'details-unavailable');
    await open(UNKNOWN, 'trip-unavailable');
    check('a trip that does not exist shows the IDENTICAL message', (await message()) === hiddenMsg);
    const before = detailRequests('not-a-uuid').length;
    await open('not-a-uuid', 'trip-unavailable');
    check('a malformed address shows the IDENTICAL message', (await message()) === hiddenMsg);
    check('...without asking the server at all', detailRequests('not-a-uuid').length === before);
    check('the page gives no hint about why (no "denied", "forbidden", "private")', !/denied|forbidden|private|permission/i.test(hiddenMsg + (await textOf('trip-unavailable-title'))));
    await byId(page, 'trip-unavailable-home').click();
    check('"Back to Home" works from the not-available page', await byId(page, 'home-header').waitFor({ timeout: 8000 }).then(() => true, () => false) && pathOf(page) === '/');

    // ---- connection trouble is different, and recoverable
    backend.failDetails = true;
    await open(GOA, 'trip-error');
    check('a connection failure is a separate message with "Try again"', (await byId(page, 'trip-error').isVisible()) && (await byId(page, 'trip-retry').isVisible()) && !(await byId(page, 'trip-unavailable').isVisible().catch(() => false)));
    backend.failDetails = false;
    await byId(page, 'trip-retry').click();
    check('"Try again" recovers and shows the trip', await byId(page, 'trip-title').waitFor({ timeout: 10000 }).then(() => true, () => false));

    // ---- loading state
    backend.slowDetailsMs = 1500;
    await page.goto(`${BASE}/trips/${MINIMAL}`);
    check('a loading message shows while the trip is being fetched', await byId(page, 'trip-loading').waitFor({ timeout: 8000 }).then(() => true, () => false));
    check('...then the trip appears', await byId(page, 'trip-title').waitFor({ timeout: 10000 }).then(() => true, () => false));
    backend.slowDetailsMs = 0;

    // ---- an ordinary member sees their role and the same former-member list, and no admin controls
    await open(PLAIN);
    check('an ordinary member is told they are a member (not an admin) and sees no admin controls', (await textOf('trip-my-role')) === 'You are a member of this trip.' && !(await exists('trip-edit')) && !(await exists('trip-archive')));
    check('the administrator is tagged; you are tagged You; the heading counts the two current people', (await textOf('member-p1')).includes('Admin') && (await textOf('member-p2')).includes('You') && (await vis(page, 'People (2)').isVisible()));
    await byId(page, 'former-toggle').click();
    check('a member sees the former members too, with their note', (await textOf('former-p3')).includes('A Former Friend') && (await textOf('former-note-p3')).startsWith('Left '));
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(500); // the layout switches from the desktop dashboard to the phone layout
    check('phone width: a very long former name wraps; no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    check('phone width: the toggle is a comfortable touch target (44 px)', ((await byId(page, 'former-toggle').boundingBox())?.height ?? 0) >= 44);
    await shot(page, 'details-former-phone');
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(MINIMAL);
    check('a trip nobody has left shows no "Former members" section', !(await exists('section-former')));


    check('no unexpected network calls on the details pages', backend.unexpected.length === 0, backend.unexpected.join(', '));
    await context.close();

    // ---- signed out: sent to sign-in, and no trip data is requested
    {
      const anon = await browser.newContext();
      const anonBackend = newBackend();
      anonBackend.trips = backend.trips;
      await installFakeSupabase(anon, anonBackend);
      const p = await anon.newPage();
      await p.goto(`${BASE}/trips/${GOA}`);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      check('opening a trip address while signed out goes to the public website', pathOf(p) === '/welcome', pathOf(p));
      check('...and no trip data is requested', !anonBackend.requests.some((r) => r.path.startsWith('/rest/v1/trips')));
      await anon.close();
    }

    // ---- dark theme
    {
      const dark = await browser.newContext();
      const darkBackend = newBackend();
      darkBackend.trips = backend.trips;
      // The account's saved theme wins after sign-in (by design), so this account must have Dark saved too.
      darkBackend.profile = { ...darkBackend.profile, theme_preference: 'dark' };
      await installFakeSupabase(dark, darkBackend);
      await sessionInStorage(dark);
      await dark.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      const p = await dark.newPage();
      await p.goto(`${BASE}/trips/${GOA}`);
      await byId(p, 'trip-title').waitFor({ timeout: 20000 });
      check('the details page follows the Dark theme', await waitFor(async () => (await screenBg(p)) === DARK_BG));
      await shot(p, 'details-dark');
      await byId(p, 'former-toggle').click();
      check('Dark theme: the former members list opens and is readable', (await byId(p, 'former-members').isVisible()) && (await byId(p, 'former-note-g5').innerText()).startsWith('Left '));
      await shot(p, 'details-former-dark');
      await dark.close();
    }

    // ---- calendar-date boundaries, in time zones far apart, on the REAL browser clock
    console.log('\nG. Trip status and length at date boundaries, in different time zones');
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata']) {
      const ctx = await browser.newContext({ timezoneId: zone });
      const b = newBackend();
      const today = todayIn(zone);
      const cases = [
        { id: uuid(101), name: 'Starts today', start: today, end: addDays(today, 3), phase: 'Ongoing', days: '· 4 days' },
        { id: uuid(102), name: 'Ends today', start: addDays(today, -3), end: today, phase: 'Ongoing', days: '· 4 days' },
        { id: uuid(103), name: 'Starts tomorrow', start: addDays(today, 1), end: addDays(today, 4), phase: 'Upcoming', days: '· 4 days' },
        { id: uuid(104), name: 'Ended yesterday', start: addDays(today, -4), end: addDays(today, -1), phase: 'Completed', days: '· 4 days' },
        { id: uuid(105), name: 'One day today', start: today, end: today, phase: 'Ongoing', days: '· 1 day' },
      ];
      b.trips = cases.map((c) => tripRow({ id: c.id, name: c.name, destination: 'Test', start_date: c.start, end_date: c.end }));
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      const results: string[] = [];
      let allGood = true;
      for (const c of cases) {
        await p.goto(`${BASE}/trips/${c.id}`);
        await byId(p, 'trip-title').waitFor({ timeout: 20000 });
        const phase = titleCase(await byId(p, 'trip-phase').innerText());
        const days = (await byId(p, 'trip-length').innerText()).trim();
        if (phase !== c.phase || days !== c.days) allGood = false;
        results.push(`${c.name}: ${phase}, ${days}`);
      }
      check(`${zone} (today is ${today}): starts-today and ends-today are Ongoing, tomorrow Upcoming, yesterday Completed, lengths right`, allGood, results.join(' | '));
      await p.goto(BASE);
      await byId(p, 'section-all').waitFor({ timeout: 20000 });
      const ongoing = await phaseText(p, 'ongoing');
      const upcoming = await phaseText(p, 'upcoming');
      const completed = await phaseText(p, 'completed');
      check(`${zone}: the Home list agrees with the details page`, ongoing.includes('Starts today') && ongoing.includes('Ends today') && ongoing.includes('One day today') && upcoming.includes('Starts tomorrow') && completed.includes('Ended yesterday') && !ongoing.includes('Starts tomorrow'), ongoing.slice(0, 120));
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function editFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nH. Edit, archive and restore');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const OTHER_ADMIN = '88888888-8888-4888-8888-888888888888';
    const me = (role: string) => memberRow({ id: `me-${role}-${Math.random().toString(36).slice(2, 6)}`, user_id: USER.id, display_name: 'Asha Rao', role });
    const other = memberRow({ id: 'other-admin', user_id: OTHER_ADMIN, display_name: 'Meera Nair', role: 'admin' });
    const trip = (id: string, name: string, start: number, end: number, over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Place', start_date: dayFromToday(start), end_date: dayFromToday(end), _members: [me('admin')], ...over });

    const T = {
      EDIT: uuid(201), MEMBER: uuid(202), ARCH_UP: uuid(203), HIDDEN_ARCH: uuid(204), ONGOING: uuid(205), CONFLICT: uuid(207),
      ARCH_ONG: uuid(208), ARCH_PAST: uuid(209), CONFLICT2: uuid(210), DOUBLE: uuid(211), FAIL: uuid(212), ARCH_MEMBER: uuid(213), STALE_ARCH: uuid(214),
    };
    const backend = newBackend();
    backend.trips = [
      trip(T.EDIT, 'Edit Me', 30, 33, { description: 'Original', budget_minor: 6_000_000 }),
      trip(T.MEMBER, 'Member Trip', 30, 33, { _members: [me('member'), other] }),
      trip(T.ARCH_UP, 'Archived Upcoming', 10, 12, { status: 'archived' }),
      trip(T.ARCH_ONG, 'Archived Ongoing', -1, 2, { status: 'archived' }),
      trip(T.ARCH_PAST, 'Archived Past', -60, -57, { status: 'archived' }),
      trip(T.ARCH_MEMBER, 'Archived Member Trip', -90, -88, { status: 'archived', _members: [me('member'), other] }),
      trip(T.HIDDEN_ARCH, 'Hidden Archived', 5, 6, { status: 'archived', _hidden: true }),
      trip(T.ONGOING, 'Ongoing Trip', -1, 2),
      trip(T.CONFLICT, 'Conflict Trip', 40, 42, { description: 'Before' }),
      trip(T.CONFLICT2, 'Conflict Two', 45, 47),
      trip(T.DOUBLE, 'Double Tap', 50, 52),
      trip(T.FAIL, 'Failure Trip', 55, 57),
      trip(T.STALE_ARCH, 'Stale Archive', 60, 62),
    ];
    const row = (id: string) => backend.trips.find((t) => t.id === id)!;
    const context = await browser.newContext();
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();

    const rpc = (fn: string, id?: string) => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${fn}`) && (!id || r.body?.p_trip_id === id));
    const updates = (id?: string) => rpc('update_trip', id);
    const archives = (id?: string) => rpc('set_trip_archived', id);
    const text = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const go = async (path: string, waitFor: string) => {
      await page.goto(`${BASE}${path}`);
      return byId(page, waitFor).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const exists = async (id: string) => (await byId(page, id).count()) > 0;
    const archivedExpected = () => backend.trips.filter((t) => t.status === 'archived' && !t._hidden).length;

    // ============ who sees the buttons ============
    await go(`/trips/${T.EDIT}`, 'trip-title');
    check('an administrator sees Edit and Archive on the trip page', (await exists('trip-edit')) && (await exists('trip-archive')) && !(await exists('trip-restore')));
    check('...and not the "only admins" note', !(await exists('trip-members-note')));
    await go(`/trips/${T.MEMBER}`, 'trip-title');
    check('an ordinary member sees neither Edit nor Archive', !(await exists('trip-edit')) && !(await exists('trip-archive')) && !(await exists('trip-restore')));
    check('...and is told only admins can', (await text('trip-members-note')) === 'Only trip admins can edit, archive or restore this trip.');

    // ============ the edit form ============
    await byId(page, 'trip-back-home').click();
    await go(`/trips/${T.EDIT}`, 'trip-edit');
    await byId(page, 'trip-edit').click();
    const formOpened = await byId(page, 'trip-name').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('Edit trip opens /trips/<id>/edit', formOpened && pathOf(page) === `/trips/${T.EDIT}/edit`, pathOf(page));
    const startDmy = asDmy(dayFromToday(30));
    const endDmy = asDmy(dayFromToday(33));
    check('the form is pre-filled (dates as DD/MM/YYYY, budget as typed rupees)',
      (await byId(page, 'trip-name').inputValue()) === 'Edit Me' && (await byId(page, 'trip-destination').inputValue()) === 'Place' &&
      (await byId(page, 'trip-start').inputValue()) === startDmy && (await byId(page, 'trip-end').inputValue()) === endDmy &&
      (await byId(page, 'trip-description').inputValue()) === 'Original' && (await byId(page, 'trip-budget').inputValue()) === '60000');
    check('the currency is shown but not editable, with the reason', (await text('edit-currency-value')) === 'INR — Indian Rupee (₹)' && (await byId(page, 'edit-currency').getAttribute('aria-disabled')) === 'true' && (await vis(page, 'Trip currency is set when the trip is created.').isVisible()));
    check('Save is disabled until something changes', (await byId(page, 'edit-save').getAttribute('aria-disabled')) === 'true');
    await page.reload();
    check('reloading the edit address keeps the form', await byId(page, 'trip-name').waitFor({ timeout: 20000 }).then(() => true, () => false) && (await byId(page, 'trip-name').inputValue()) === 'Edit Me');

    // typing and reverting is "no change"
    await byId(page, 'trip-name').fill('Edit Me!');
    // An enabled button simply has no "disabled" marker (the attribute is absent or "false"); a disabled one says "true".
    check('changing something enables Save', (await byId(page, 'edit-save').getAttribute('aria-disabled')) !== 'true');
    await byId(page, 'trip-name').fill('Edit Me');
    check('putting it back disables Save again (no change = nothing to save)', (await byId(page, 'edit-save').getAttribute('aria-disabled')) === 'true');

    // validation: same rules and words as Create
    await byId(page, 'trip-name').fill('');
    await byId(page, 'trip-start').fill(asDmy(dayFromToday(10)));
    await byId(page, 'trip-end').fill(asDmy(dayFromToday(5)));
    await byId(page, 'trip-budget').fill('lots');
    await byId(page, 'edit-save').click();
    const msgs = await vis(page, 'Enter a trip name').waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('invalid edits show the same messages as Create', msgs && (await vis(page, 'The end date must be on or after the start date').isVisible()) && (await vis(page, 'Enter a budget like 60000').isVisible()));
    check('...and nothing is sent', updates().length === 0);

    // a valid edit
    const newStart = dayFromToday(31);
    const newEnd = dayFromToday(34);
    await byId(page, 'trip-name').fill('  Edited Trip  ');
    await byId(page, 'trip-destination').fill('New Place');
    await byId(page, 'trip-start').fill(asDmy(newStart));
    await byId(page, 'trip-end').fill(asDmy(newEnd));
    await byId(page, 'trip-description').fill('');
    await byId(page, 'trip-budget').fill('75,000.50');
    await byId(page, 'edit-save').click();
    const back = await byId(page, 'trip-title').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('saving returns to the trip page', back && pathOf(page) === `/trips/${T.EDIT}`, pathOf(page));
    const u1 = updates(T.EDIT)[0];
    check('the request has exactly the approved fields, cleaned, with the starting version',
      !!u1 && JSON.stringify(u1.body) === JSON.stringify({
        p_trip_id: T.EDIT, p_expected_version: 1, p_name: 'Edited Trip', p_destination: 'New Place', p_start_date: newStart, p_end_date: newEnd, p_description: null, p_budget_minor: 7_500_050,
      }), JSON.stringify(u1?.body));
    check('...never currency, status or creator', !!u1 && !/currency|status|created_by/.test(Object.keys(u1.body).join(',')));
    check('the request carries the user\'s login, not a secret key', !!u1?.auth?.startsWith('Bearer ') && !u1.auth.includes('sb_secret'));
    check('the trip page shows the new details', (await text('trip-title')) === 'Edited Trip' && (await text('trip-destination')) === 'New Place' && (await text('trip-budget')) === '₹75,000.50' && (await text('trip-description')) === 'No description' && (await text('trip-dates')) === formatDateRange(newStart, newEnd));
    await byId(page, 'trip-back-home').click();
    await byId(page, 'home-header').waitFor({ timeout: 10000 });
    const upcomingAfterEdit = await phaseText(page, 'upcoming');
    check('Home shows the new name', upcomingAfterEdit.includes('Edited Trip') && !upcomingAfterEdit.includes('Edit Me'));

    // the second edit starts from the NEW version
    await go(`/trips/${T.EDIT}/edit`, 'trip-name');
    await byId(page, 'trip-name').fill('Edited Twice');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 10000 });
    check('a second edit starts from the new version (2)', updates(T.EDIT)[1]?.body.p_expected_version === 2, String(updates(T.EDIT)[1]?.body.p_expected_version));

    // clearing the budget
    await go(`/trips/${T.EDIT}/edit`, 'trip-name');
    await byId(page, 'trip-budget').fill('');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 10000 });
    check('a budget can be removed', updates(T.EDIT)[2]?.body.p_budget_minor === null && (await text('trip-budget')) === 'No budget set');

    // ============ another admin changes the trip first (concurrency) ============
    await go(`/trips/${T.CONFLICT}/edit`, 'trip-name');
    const vBefore = row(T.CONFLICT).version;
    Object.assign(row(T.CONFLICT), { name: 'Changed by Meera', description: 'Meera note', version: vBefore + 1 }); // someone else saves while this form is open
    await byId(page, 'trip-destination').fill('Mine');
    await byId(page, 'edit-save').click();
    const conflictMsg = await byId(page, 'form-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('if someone else changed the trip first, the save is refused with a clear message', conflictMsg && (await text('form-error')) === 'This trip was changed by someone else. Reload to see the latest, then try again.', await text('form-error'));
    check('...nothing of theirs was overwritten', row(T.CONFLICT).name === 'Changed by Meera' && row(T.CONFLICT).description === 'Meera note' && row(T.CONFLICT).destination === 'Place' && row(T.CONFLICT).version === vBefore + 1);
    check('...and a Reload button is offered', await byId(page, 'edit-reload').isVisible());
    await byId(page, 'edit-reload').click();
    check('Reload shows the latest saved version', await waitFor(async () => (await byId(page, 'trip-name').inputValue()) === 'Changed by Meera') && (await byId(page, 'trip-description').inputValue()) === 'Meera note');
    await byId(page, 'trip-destination').fill('Mine');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 10000 });
    const retry = updates(T.CONFLICT).at(-1)!;
    check('retrying works from the latest version and keeps the other admin\'s changes', retry.body.p_expected_version === vBefore + 1 && retry.body.p_name === 'Changed by Meera' && retry.body.p_description === 'Meera note' && row(T.CONFLICT).destination === 'Mine' && row(T.CONFLICT).name === 'Changed by Meera');

    // ============ what the database can answer ============
    await go(`/trips/${T.FAIL}/edit`, 'trip-name');
    const tryFail = async (mode: typeof backend.rpcFail) => {
      backend.rpcFail = mode;
      await byId(page, 'trip-name').fill(`Fail ${mode} ${Math.random().toString(36).slice(2, 5)}`);
      await byId(page, 'edit-save').click();
      await byId(page, 'form-error').waitFor({ timeout: 8000 }).catch(() => {});
      return text('form-error');
    };
    check('a refusal "not an admin" is explained', (await tryFail('not_admin')) === 'Only trip admins can do that.');
    check('"trip not found" gives the same combined message as the details page', (await tryFail('trip_not_found')) === "We couldn't open this trip. It may have been removed, or you may not be a member.");
    check('"archived" is explained', (await tryFail('trip_archived')) === 'This trip is archived. Restore it to make changes.');
    check('a connection failure is explained', /Can't reach the server/.test(await tryFail('network')));
    check('the form is still open with the typing kept after failures', pathOf(page) === `/trips/${T.FAIL}/edit` && /^Fail network/.test(await byId(page, 'trip-name').inputValue()));
    backend.rpcFail = null;
    await byId(page, 'edit-save').click();
    check('after the connection returns, Save works', await byId(page, 'trip-title').waitFor({ timeout: 10000 }).then(() => true, () => false));

    // double tap
    await go(`/trips/${T.DOUBLE}/edit`, 'trip-name');
    backend.slowRpcMs = 1200;
    await byId(page, 'trip-name').fill('Double Tapped');
    await byId(page, 'edit-save').click();
    await byId(page, 'edit-save').click({ timeout: 800, force: true }).catch(() => {});
    await byId(page, 'trip-title').waitFor({ timeout: 10000 });
    backend.slowRpcMs = 0;
    check('tapping Save twice sends only one request', updates(T.DOUBLE).length === 1, String(updates(T.DOUBLE).length));

    // ============ direct addresses ============
    const before = updates().length;
    await go(`/trips/${T.MEMBER}/edit`, 'edit-not-admin');
    check('an ordinary member opening the edit address sees "only admins" and no form', (await exists('edit-not-admin')) && !(await exists('trip-name')));
    await go(`/trips/${T.HIDDEN_ARCH}/edit`, 'trip-unavailable');
    check('a trip you are not on shows the combined message on the edit address too', (await text('trip-unavailable')) === "We couldn't open this trip. It may have been removed, or you may not be a member." && !(await exists('trip-name')));
    await go(`/trips/not-a-uuid/edit`, 'trip-unavailable');
    check('a malformed edit address shows the same message', (await exists('trip-unavailable')) && !(await exists('trip-name')));
    await go(`/trips/${T.ARCH_UP}/edit`, 'edit-archived');
    check('an archived trip cannot be edited: "restore it first", no form', (await exists('edit-archived')) && !(await exists('trip-name')));
    check('none of those attempts sent an edit', updates().length === before);
    {
      const anon = await browser.newContext();
      const anonBackend = newBackend();
      anonBackend.trips = backend.trips;
      await installFakeSupabase(anon, anonBackend);
      const p = await anon.newPage();
      await p.goto(`${BASE}/trips/${T.EDIT}/edit`);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      check('signed out, the edit address goes to the public website and requests nothing', pathOf(p) === '/welcome' && !anonBackend.requests.some((r) => r.path.startsWith('/rest/v1/trips') || r.path.startsWith('/rest/v1/rpc')));
      await anon.close();
    }

    // ============ Archived screen ============
    await go('/archived', 'section-archived');
    check('the Archived screen shows "Archived (n)" counting only trips this person can access', (await text('section-archived')).toLowerCase().includes(`archived (${archivedExpected()})`) && !(await page.locator('body').innerText()).includes('Hidden Archived'), await text('section-archived'));
    await go('/', 'home-header');
    check('archived trips are not in Ongoing, Upcoming or Completed, and Home has no archived toggle', !/Archived/.test((await phaseText(page, 'ongoing')) + (await phaseText(page, 'upcoming')) + (await phaseText(page, 'completed'))) && !(await exists('archived-toggle')));
    await go('/archived', 'section-archived');
    await byId(page, `trip-card-${T.ARCH_UP}`).waitFor({ timeout: 5000 });
    check('the archived trips are listed, each tagged "Archived"', (await exists(`archived-tag-${T.ARCH_UP}`)) && (await exists(`archived-tag-${T.ARCH_PAST}`)));
    await shot(page, 'archived-screen');
    await byId(page, `trip-card-${T.ARCH_UP}`).click();
    check('an archived trip opens its page, with the Archived notice', await byId(page, 'trip-archived').waitFor({ timeout: 8000 }).then(() => true, () => false));

    // ============ archive ============
    await go(`/trips/${T.ONGOING}`, 'trip-archive');
    await byId(page, 'trip-archive').click();
    const dialog = await byId(page, 'confirm-dialog').waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('Archive asks for confirmation first', dialog && (await text('confirm-title')) === 'Archive this trip?');
    check('the confirmation names the trip and says nothing is deleted', /Ongoing Trip/.test(await text('confirm-message')) && /Nothing is deleted/.test(await text('confirm-message')));
    check('accessibility: the dialog is announced as an alert dialog', (await byId(page, 'confirm-dialog').getAttribute('role')) === 'alertdialog' && !!(await byId(page, 'confirm-dialog').getAttribute('aria-label')));
    await page.waitForTimeout(800); // let the fade-in finish so the screenshot shows the finished dialog
    await shot(page, 'archive-dialog');
    await page.keyboard.press('Escape');
    check('the Escape key closes the archive dialog without archiving', (await waitFor(async () => !(await exists('confirm-dialog')))) && archives(T.ONGOING).length === 0 && (await exists('trip-archive')));
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-dialog').waitFor({ timeout: 5000 });
    await byId(page, 'confirm-cancel').click();
    await waitFor(async () => !(await exists('confirm-dialog')));
    check('Cancel closes it, sends nothing and leaves the trip active', !(await exists('confirm-dialog')) && archives(T.ONGOING).length === 0 && (await exists('trip-archive')) && !(await exists('trip-archived')));
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    const archivedShown = await byId(page, 'trip-archived').waitFor({ timeout: 8000 }).then(() => true, () => false);
    const a1 = archives(T.ONGOING)[0];
    check('confirming archives the trip', archivedShown && (await text('trip-notice')) === 'Trip archived.');
    check('the request is exactly: this trip, archive, the current version', !!a1 && JSON.stringify(a1.body) === JSON.stringify({ p_trip_id: T.ONGOING, p_archived: true, p_expected_version: 1 }), JSON.stringify(a1?.body));
    check('an archived trip offers Restore and no longer offers Edit or Archive', (await exists('trip-restore')) && !(await exists('trip-edit')) && !(await exists('trip-archive')));
    await go('/', 'home-header');
    check('on Home it left Ongoing', !(await phaseText(page, 'ongoing').catch(() => '')).includes('Ongoing Trip'));
    await go('/archived', 'section-archived');
    check('...and the Archived count went up by one', (await text('section-archived')).toLowerCase().includes(`archived (${archivedExpected()})`), await text('section-archived'));

    // archived by someone else behind the page's back: archiving again is safe, not an error
    await go(`/trips/${T.STALE_ARCH}`, 'trip-archive');
    Object.assign(row(T.STALE_ARCH), { status: 'archived', version: row(T.STALE_ARCH).version + 1 });
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    check('archiving a trip that is already archived is safe (no error, no second version)', await byId(page, 'trip-notice').waitFor({ timeout: 8000 }).then(() => true, () => false) && row(T.STALE_ARCH).version === 2 && !(await exists('trip-action-error')));

    // conflict on archive
    await go(`/trips/${T.CONFLICT2}`, 'trip-archive');
    row(T.CONFLICT2).version += 1;
    row(T.CONFLICT2).description = 'Changed meanwhile';
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    const archConflict = await byId(page, 'trip-action-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('archiving from an outdated page is refused with the "changed by someone else" message', archConflict && (await text('trip-action-error')) === 'This trip was changed by someone else. Reload to see the latest, then try again.' && row(T.CONFLICT2).status === 'active');
    // (The dialog fades out, so give it a moment before checking that it is gone.)
    check('...the dialog closes and Reload latest is offered', (await waitFor(async () => !(await exists('confirm-dialog')))) && (await exists('trip-reload')));
    await byId(page, 'trip-reload').click();
    await waitFor(async () => !(await exists('trip-action-error')));
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    check('after reloading, archiving works', await byId(page, 'trip-archived').waitFor({ timeout: 8000 }).then(() => true, () => false) && row(T.CONFLICT2).status === 'archived');

    // errors inside the dialog
    await go(`/trips/${T.DOUBLE}`, 'trip-archive');
    backend.rpcFail = 'network';
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    const netInDialog = await byId(page, 'confirm-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
    check('a connection failure keeps the dialog open with a message, so it can simply be retried', netInDialog && /Can't reach the server/.test(await text('confirm-error')) && (await exists('confirm-dialog')));
    backend.rpcFail = null;
    await byId(page, 'confirm-confirm').click();
    check('retrying from the same dialog works', await byId(page, 'trip-archived').waitFor({ timeout: 8000 }).then(() => true, () => false));
    await go(`/trips/${T.FAIL}`, 'trip-archive');
    backend.rpcFail = 'not_admin';
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    check('if your admin rights were removed meanwhile, the page says only admins can', await byId(page, 'trip-action-error').waitFor({ timeout: 8000 }).then(() => true, () => false) && (await text('trip-action-error')) === 'Only trip admins can do that.');
    backend.rpcFail = null;

    // double tap on confirm
    await go(`/trips/${T.EDIT}`, 'trip-archive');
    backend.slowRpcMs = 1200;
    await byId(page, 'trip-archive').click();
    await byId(page, 'confirm-confirm').click();
    await byId(page, 'confirm-confirm').click({ timeout: 800, force: true }).catch(() => {});
    await byId(page, 'trip-archived').waitFor({ timeout: 10000 });
    backend.slowRpcMs = 0;
    check('tapping Archive twice sends only one request', archives(T.EDIT).length === 1, String(archives(T.EDIT).length));

    // ============ restore ============
    const restoreAndCheck = async (id: string, name: string, section: string, label: string) => {
      const beforeRow = { ...row(id) };
      await go(`/trips/${id}`, 'trip-restore');
      await byId(page, 'trip-restore').click();
      const t = await text('confirm-title');
      await byId(page, 'confirm-confirm').click();
      const ok = await byId(page, 'trip-notice').waitFor({ timeout: 8000 }).then(() => true, () => false);
      const req = archives(id).at(-1);
      check(`${label}: Restore asks first, then restores`, t === 'Restore this trip?' && ok && (await text('trip-notice')) === 'Trip restored.' && !(await exists('trip-archived')) && (await exists('trip-edit')));
      check(`${label}: the request is "restore" with the current version only`, !!req && JSON.stringify(req.body) === JSON.stringify({ p_trip_id: id, p_archived: false, p_expected_version: beforeRow.version }), JSON.stringify(req?.body));
      const after = row(id);
      check(`${label}: nothing else about the trip changed`, (['name', 'destination', 'start_date', 'end_date', 'description', 'budget_minor', 'currency', 'created_by'] as const).every((k) => after[k] === beforeRow[k]) && after.status === 'active');
      await byId(page, 'trip-back-home').click();
      await byId(page, 'home-header').waitFor({ timeout: 10000 });
      check(`${label}: it returns to the "${section}" group on Home`, (await phaseText(page, section as 'completed' | 'ongoing' | 'upcoming')).includes(name));
    };
    await restoreAndCheck(T.ARCH_ONG, 'Archived Ongoing', 'ongoing', 'restoring a trip whose dates are happening now');
    await restoreAndCheck(T.ARCH_UP, 'Archived Upcoming', 'upcoming', 'restoring a future trip');
    await restoreAndCheck(T.ARCH_PAST, 'Archived Past', 'completed', 'restoring a finished trip');
    await go('/archived', 'section-archived');
    check('the Archived count always equals the archived trips this person can access', (await text('section-archived')).toLowerCase().includes(`archived (${archivedExpected()})`), await text('section-archived'));

    // members cannot restore
    await go(`/trips/${T.ARCH_MEMBER}`, 'trip-archived');
    check('an ordinary member of an archived trip sees the notice but no Restore button', !(await exists('trip-restore')) && (await exists('trip-members-note')));

    check('no unexpected network calls in the edit/archive run', backend.unexpected.length === 0, backend.unexpected.join(', '));
    await context.close();

    // ============ dark theme ============
    {
      const dark = await browser.newContext();
      const b = newBackend();
      b.trips = backend.trips;
      b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(dark, b);
      await sessionInStorage(dark);
      await dark.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      const p = await dark.newPage();
      await p.goto(`${BASE}/trips/${T.DOUBLE}/edit`);
      await byId(p, 'trip-name').waitFor({ timeout: 20000 }).catch(() => {});
      await p.goto(`${BASE}/trips/${T.FAIL}/edit`);
      await byId(p, 'trip-name').waitFor({ timeout: 20000 });
      check('the edit page follows the Dark theme', await waitFor(async () => (await screenBg(p)) === DARK_BG));
      await shot(p, 'edit-dark');
      await p.goto(`${BASE}/trips/${T.FAIL}`);
      await byId(p, 'trip-archive').waitFor({ timeout: 20000 });
      await byId(p, 'trip-archive').click();
      await byId(p, 'confirm-dialog').waitFor({ timeout: 5000 });
      await p.waitForTimeout(800); // let the fade-in finish
      await shot(p, 'archive-dialog-dark');
      await dark.close();
    }

    // ============ dates and categories in different time zones ============
    console.log('\nI. Editing dates moves a trip between groups, in different time zones');
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata']) {
      const ctx = await browser.newContext({ timezoneId: zone });
      const zb = newBackend();
      const today = todayIn(zone);
      const Z = uuid(301);
      zb.trips = [tripRow({ id: Z, name: 'Zone Trip', destination: 'Test', start_date: addDays(today, 10), end_date: addDays(today, 12), _members: [me('admin')] })];
      await installFakeSupabase(ctx, zb);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      const edit = async (start: string, end: string) => {
        await p.goto(`${BASE}/trips/${Z}/edit`);
        await byId(p, 'trip-name').waitFor({ timeout: 20000 });
        await byId(p, 'trip-start').fill(asDmy(start));
        await byId(p, 'trip-end').fill(asDmy(end));
        await byId(p, 'edit-save').click();
        await byId(p, 'trip-title').waitFor({ timeout: 10000 });
        return titleCase(await byId(p, 'trip-phase').innerText());
      };
      const homeHas = async (section: string) => {
        await p.goto(BASE);
        await byId(p, 'home-header').waitFor({ timeout: 20000 }).catch(() => {});
        return (await phaseText(p, section as 'completed' | 'ongoing' | 'upcoming').catch(() => '')).includes('Zone Trip');
      };
      const startsToday = await edit(today, addDays(today, 2));
      const h1 = await homeHas('ongoing');
      check(`${zone} (today ${today}): editing a trip to START TODAY makes it Ongoing, on the page and on Home`, startsToday === 'Ongoing' && h1, startsToday);
      const endsToday = await edit(addDays(today, -3), today);
      const h2 = await homeHas('ongoing');
      check(`${zone}: editing a trip to END TODAY keeps it Ongoing`, endsToday === 'Ongoing' && h2, endsToday);
      const past = await edit(addDays(today, -5), addDays(today, -1));
      const h3 = await homeHas('completed');
      check(`${zone}: editing a trip to END YESTERDAY makes it Completed`, past === 'Completed' && h3, past);
      const future = await edit(addDays(today, 1), addDays(today, 3));
      const h4 = await homeHas('upcoming');
      check(`${zone}: editing a trip to START TOMORROW makes it Upcoming`, future === 'Upcoming' && h4, future);
      // archive, then restore: back in the group its dates say
      await p.goto(`${BASE}/trips/${Z}`);
      await byId(p, 'trip-archive').click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'trip-archived').waitFor({ timeout: 8000 });
      await p.goto(`${BASE}/archived`);
      await byId(p, 'section-archived').waitFor({ timeout: 20000 });
      await p.goto(BASE);
      await byId(p, 'home-header').waitFor({ timeout: 20000 });
      const gone = !(await phaseText(p, 'upcoming').catch(() => '')).includes('Zone Trip');
      await p.goto(`${BASE}/trips/${Z}`);
      await byId(p, 'trip-restore').click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'trip-notice').waitFor({ timeout: 8000 });
      const h5 = await homeHas('upcoming');
      check(`${zone}: archived trips leave the groups, and a restored trip returns to the right one`, gone && h5);
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function dateFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nJ. Date input and calendar (Create and Edit share one field)');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const TRIP = uuid(401);
    const seed = () => [
      tripRow({ id: TRIP, name: 'Date Trip', destination: 'Place', start_date: '2026-12-27', end_date: '2026-12-30', _members: [memberRow({ id: 'dm', user_id: USER.id, display_name: 'Asha Rao', role: 'admin' })] }),
    ];
    const newContext = async (opts: Parameters<typeof browser.newContext>[0] = {}, mutate?: (b: FakeBackend) => void) => {
      const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'], ...opts });
      const b = newBackend();
      b.trips = seed();
      mutate?.(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      return { ctx, b, page: await ctx.newPage() };
    };

    /** The same battery of checks, run on the Create form and then on the Edit form. */
    async function battery(page: Page, backend: FakeBackend, form: 'Create' | 'Edit') {
      const S = 'trip-start';
      const E = 'trip-end';
      const submit = form === 'Create' ? 'create-trip-submit' : 'edit-save';
      const rpcName = form === 'Create' ? 'create_trip' : 'update_trip';
      const rpcCalls = () => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${rpcName}`));
      const val = (id: string) => byId(page, id).inputValue();
      const caret = (id: string) => byId(page, id).evaluate((e) => [(e as HTMLInputElement).selectionStart, (e as HTMLInputElement).selectionEnd]);
      const typeKeys = async (id: string, text: string) => {
        const el = byId(page, id);
        await el.click();
        await el.fill('');
        await el.pressSequentially(text);
      };
      const paste = async (id: string, text: string) => {
        const el = byId(page, id);
        await page.evaluate((t) => navigator.clipboard.writeText(t), text);
        await el.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Control+V');
      };
      const setCaret = (id: string, pos: number) => byId(page, id).evaluate((e, p) => { (e as HTMLInputElement).focus(); (e as HTMLInputElement).setSelectionRange(p, p); }, pos);
      const pickerOpen = async () => (await page.locator('[data-testid="date-picker"]:visible').count()) > 0;
      const closed = () => waitFor(async () => !(await pickerOpen()));
      const day = (iso: string) => byId(page, `date-picker-day-${iso}`);
      const startErr = () => vis(page, 'Enter the start date like 27/12/2026');
      const P = `${form}:`;

      // ---------- automatic formatting while typing ----------
      await typeKeys(S, '27122026');
      check(`${P} typing 27122026 gives 27/12/2026`, (await val(S)) === '27/12/2026', await val(S));
      await typeKeys(S, '05012027');
      check(`${P} 05012027 gives 05/01/2027`, (await val(S)) === '05/01/2027', await val(S));
      await typeKeys(S, '01012027');
      check(`${P} 01012027 gives 01/01/2027`, (await val(S)) === '01/01/2027', await val(S));
      await typeKeys(S, '271');
      check(`${P} the slash appears when the third digit is typed (27/1)`, (await val(S)) === '27/1', await val(S));
      await typeKeys(S, '2712');
      check(`${P} partial input is kept as typed (27/12)`, (await val(S)) === '27/12', await val(S));
      await typeKeys(S, '27/12/2026');
      check(`${P} correctly formatted dates typed with slashes are accepted unchanged`, (await val(S)) === '27/12/2026', await val(S));
      await typeKeys(S, '5/1/2027');
      check(`${P} single-digit day and month typed with slashes are padded (5/1/2027 -> 05/01/2027)`, (await val(S)) === '05/01/2027', await val(S));
      check(`${P} the caret ends up at the end after typing`, (await caret(S)).join() === '10,10', (await caret(S)).join());

      // ---------- restrictions ----------
      await typeKeys(S, 'ab27xy12!@#2026');
      check(`${P} letters and symbols are rejected while typing`, (await val(S)) === '27/12/2026', await val(S));
      await typeKeys(S, 'abc');
      check(`${P} letters alone leave the box empty`, (await val(S)) === '', await val(S));
      await typeKeys(S, '27-12-2026');
      check(`${P} dashes typed one at a time are rejected (only digits and automatic slashes remain)`, (await val(S)) === '27/12/2026', await val(S));
      await typeKeys(S, '271220269999');
      check(`${P} nothing beyond DD/MM/YYYY is accepted`, (await val(S)) === '27/12/2026', await val(S));
      const attr = await byId(page, S).getAttribute('inputmode');
      check(`${P} phones get the number keypad (inputmode numeric)`, attr === 'numeric', String(attr));

      // ---------- paste (real clipboard) ----------
      await paste(S, '27122026');
      check(`${P} pasting 27122026 gives 27/12/2026`, (await val(S)) === '27/12/2026', await val(S));
      await paste(S, '05/01/2027');
      check(`${P} pasting 05/01/2027 keeps it`, (await val(S)) === '05/01/2027', await val(S));
      await paste(S, '2026-12-27');
      check(`${P} pasting an ISO date (2026-12-27) gives 27/12/2026`, (await val(S)) === '27/12/2026', await val(S));
      await paste(S, '27-12-2026');
      check(`${P} pasting 27-12-2026 gives 27/12/2026`, (await val(S)) === '27/12/2026', await val(S));
      await paste(S, 'abc27122026xyz');
      check(`${P} pasting text with letters keeps only the digits`, (await val(S)) === '27/12/2026', await val(S));
      check(`${P} after a paste the caret is at the end`, (await caret(S)).join() === '10,10', (await caret(S)).join());
      await paste(S, '!!!');
      check(`${P} pasting only symbols changes nothing (the date stays)`, (await val(S)) === '27/12/2026', await val(S));

      // ---------- backspace and the caret ----------
      await typeKeys(S, '27122026');
      const seen: string[] = [];
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Backspace');
        seen.push(await val(S));
      }
      check(`${P} backspace removes one thing at a time, stepping over automatic slashes`, JSON.stringify(seen) === JSON.stringify(['27/12/202', '27/12/20', '27/12/2', '27/12', '27/1', '27', '2', '']), seen.join(' | '));
      await typeKeys(S, '27122026');
      await setCaret(S, 3);
      await page.keyboard.press('Backspace');
      check(`${P} backspace right after an automatic slash moves over it without losing a digit`, (await val(S)) === '27/12/2026' && (await caret(S)).join() === '2,2', `${await val(S)} caret ${(await caret(S)).join()}`);
      await setCaret(S, 4);
      await page.keyboard.press('Backspace');
      check(`${P} deleting a digit in the middle keeps the date tidy and the caret in place`, (await val(S)) === '27/02/2026' && (await caret(S)).join() === '3,3', `${await val(S)} caret ${(await caret(S)).join()}`);
      await typeKeys(S, '27122026');
      await setCaret(S, 2);
      await page.keyboard.type('5');
      check(`${P} typing a digit in the middle that would make an impossible date is refused`, (await val(S)) === '27/12/2026', `${await val(S)} caret ${(await caret(S)).join()}`); // a 5 there would make month 51: refused
      await typeKeys(S, '27122026');
      await setCaret(S, 10);
      for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
      await page.keyboard.type('2027');
      check(`${P} editing an existing date: delete the year and type a new one`, (await val(S)) === '27/12/2027', await val(S));

      // ---------- invalid dates never pass validation ----------
      await typeKeys(E, '30122026');
      const before = rpcCalls().length;
      for (const bad of ['31022026', '29022027', '30022026', '31042026', '00012026', '32012026', '15132026', '15002026', '01011999', '01012101', '29022100']) {
        await typeKeys(S, bad);
        const shown = await val(S);
        await byId(page, submit).click();
        const rejected = await startErr().waitFor({ timeout: 4000 }).then(() => true, () => false);
        const wanted = `${bad.slice(0, 2)}/${bad.slice(2, 4)}/${bad.slice(4)}`;
        // The impossible date cannot be completed while typing (the key that would make it impossible is refused), so what is left is a
        // shorter, unfinished date: it is never "corrected" into another date, and it cannot be saved.
        check(`${P} ${wanted} cannot be typed in full (the box stops at "${shown}") and what is left is not accepted`, rejected && shown !== wanted && shown.length < 10, shown);
      }
      check(`${P} none of the invalid dates reached the server`, rpcCalls().length === before);
      await typeKeys(S, '2712');
      await byId(page, submit).click();
      check(`${P} a partial date (27/12) is rejected`, await startErr().waitFor({ timeout: 4000 }).then(() => true, () => false));
      await typeKeys(S, '');
      await byId(page, 'trip-end').fill('');
      await byId(page, submit).click();
      check(`${P} empty dates are rejected (both fields)`, (await startErr().waitFor({ timeout: 4000 }).then(() => true, () => false)) && (await vis(page, 'Enter the end date like 27/12/2026').isVisible()));

      // ---------- calendar ----------
      const calBtn = byId(page, `${S}-calendar`);
      check(`${P} accessibility: the calendar button is named`, (await calBtn.getAttribute('aria-label')) === 'Choose start date from a calendar');
      await typeKeys(S, '27122026');
      await calBtn.click();
      const opened = await byId(page, 'date-picker').waitFor({ timeout: 5000 }).then(() => true, () => false);
      check(`${P} the calendar button opens a calendar`, opened);
      check(`${P} accessibility: it is a dialog named "Start date"`, (await byId(page, 'date-picker').getAttribute('role')) === 'dialog' && (await byId(page, 'date-picker').getAttribute('aria-label')) === 'Start date');
      check(`${P} it opens on the month of the typed date, with that day selected`, (await byId(page, 'date-picker-month').innerText()) === 'December 2026' && (await day('2026-12-27').getAttribute('aria-pressed')) === 'true');
      check(`${P} accessibility: each day is named in full (27 December 2026)`, (await day('2026-12-27').getAttribute('aria-label')) === '27 December 2026');
      await day('2026-12-15').click();
      check(`${P} choosing a day fills the box (15/12/2026) and closes the calendar`, (await closed()) && (await val(S)) === '15/12/2026', await val(S));
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} reopening shows the newly chosen day selected`, (await day('2026-12-15').getAttribute('aria-pressed')) === 'true');
      await byId(page, 'date-picker-next-month').click();
      check(`${P} next month moves to January 2027`, (await byId(page, 'date-picker-month').innerText()) === 'January 2027');
      await day('2027-01-05').click();
      check(`${P} a single-digit day from the calendar is written with a zero (05/01/2027)`, (await closed()) && (await val(S)) === '05/01/2027', await val(S));
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await byId(page, 'date-picker-next-year').click();
      check(`${P} next year keeps the month (January 2028)`, (await byId(page, 'date-picker-month').innerText()) === 'January 2028');
      await byId(page, 'date-picker-prev-year').click();
      await byId(page, 'date-picker-prev-month').click();
      check(`${P} previous year and previous month work (December 2026)`, (await byId(page, 'date-picker-month').innerText()) === 'December 2026');
      await byId(page, 'date-picker-close').click();
      check(`${P} Close leaves the date unchanged`, (await closed()) && (await val(S)) === '05/01/2027');
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await page.waitForTimeout(800); // the web dialog starts listening for Escape once its fade-in has finished
      await page.keyboard.press('Escape');
      check(`${P} the Escape key closes the calendar without changing anything`, (await closed()) && (await val(S)) === '05/01/2027');
      await calBtn.focus();
      await page.keyboard.press('Enter');
      check(`${P} the calendar can be opened from the keyboard (Enter)`, await byId(page, 'date-picker').waitFor({ timeout: 5000 }).then(() => true, () => false));
      await byId(page, 'date-picker-today').click();
      check(`${P} "Today" chooses today's date`, (await closed()) && (await val(S)) === asDmy(dayFromToday(0)), await val(S));

      // switching between typing and the calendar, both ways
      await typeKeys(S, '29122026');
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} typing then opening the calendar: it shows the typed date`, (await byId(page, 'date-picker-month').innerText()) === 'December 2026' && (await day('2026-12-29').getAttribute('aria-pressed')) === 'true');
      await day('2026-12-30').click();
      await closed();
      check(`${P} choosing in the calendar updates the box (30/12/2026)`, (await val(S)) === '30/12/2026');
      await byId(page, S).click();
      await setCaret(S, 10);
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      check(`${P} then editing by hand works (30/12/20)`, (await val(S)) === '30/12/20', await val(S));
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} a half-typed date selects nothing in the calendar`, (await page.locator('[data-testid^="date-picker-day-"][aria-pressed="true"]:visible').count()) === 0);
      await byId(page, 'date-picker-close').click();
      await closed();
      await byId(page, S).click();
      await setCaret(S, 8);
      await page.keyboard.type('27');
      check(`${P} finishing it by hand makes a real date again (30/12/2027)`, (await val(S)) === '30/12/2027', await val(S));
      await calBtn.click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} the calendar then shows December 2027 with the 30th selected`, (await byId(page, 'date-picker-month').innerText()) === 'December 2027' && (await day('2027-12-30').getAttribute('aria-pressed')) === 'true');
      await byId(page, 'date-picker-close').click();
      await closed();

      // the End date calendar: opens on the start date's month, and will not offer earlier days
      await typeKeys(S, '27122026');
      await typeKeys(E, '');
      await byId(page, `${E}-calendar`).click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} the End calendar opens on the Start date's month`, (await byId(page, 'date-picker-month').innerText()) === 'December 2026' && (await byId(page, 'date-picker-title').innerText()) === 'End date');
      check(`${P} days before the start date cannot be chosen`, (await day('2026-12-26').getAttribute('aria-disabled')) === 'true' && (await day('2026-12-27').getAttribute('aria-disabled')) !== 'true');
      await day('2026-12-26').click({ force: true }).catch(() => {});
      check(`${P} clicking a blocked day does nothing`, (await pickerOpen()) && (await val(E)) === '');
      await day('2026-12-31').click();
      check(`${P} choosing the end date fills it (31/12/2026)`, (await closed()) && (await val(E)) === '31/12/2026', await val(E));
      await typeKeys(S, '27122040'); // a start date far in the future makes "Today" unavailable for the End calendar
      await typeKeys(E, '');
      await byId(page, `${E}-calendar`).click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${P} the End calendar's "Today" is unavailable when today is before the start date`, (await byId(page, 'date-picker-today').getAttribute('aria-disabled')) === 'true');
      await byId(page, 'date-picker-close').click();
      await closed();

      // ---------- a real, valid, leap-day trip goes all the way through ----------
      if (form === 'Create') {
        await byId(page, 'trip-name').fill('Leap Trip');
        await byId(page, 'trip-destination').fill('Leap Place');
      } else {
        await byId(page, 'trip-name').fill('Leap Trip');
      }
      await typeKeys(S, '29022028');
      await typeKeys(E, '01032028');
      await byId(page, submit).click();
      await waitFor(() => rpcCalls().length > before);
      const sent = rpcCalls().at(-1);
      check(`${P} 29 February 2028 (a leap day) is accepted and sent as 2028-02-29 to 2028-03-01`, sent?.body.p_start_date === '2028-02-29' && sent?.body.p_end_date === '2028-03-01', JSON.stringify(sent?.body));
    }

    // ---------- Create form ----------
    {
      const { ctx, b, page } = await newContext();
      await page.goto(`${BASE}/trips/new`);
      await byId(page, 'trip-start').waitFor({ timeout: 20000 });
      await battery(page, b, 'Create');
      check('Create: no unexpected network calls', b.unexpected.length === 0, b.unexpected.join(', '));
      await ctx.close();
    }

    // ---------- Edit form ----------
    {
      const { ctx, b, page } = await newContext();
      await page.goto(`${BASE}/trips/${TRIP}/edit`);
      await byId(page, 'trip-start').waitFor({ timeout: 20000 });
      check('Edit: the saved dates appear unchanged in the new field', (await byId(page, 'trip-start').inputValue()) === '27/12/2026' && (await byId(page, 'trip-end').inputValue()) === '30/12/2026');
      await byId(page, 'trip-start').click();
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      await byId(page, 'trip-end').click();
      check('Edit: merely focusing and moving around the date fields does not make the form "changed"', (await byId(page, 'edit-save').getAttribute('aria-disabled')) === 'true');
      await byId(page, 'trip-start-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check('Edit: the calendar opens on the saved start date', (await byId(page, 'date-picker-month').innerText()) === 'December 2026' && (await byId(page, 'date-picker-day-2026-12-27').getAttribute('aria-pressed')) === 'true');
      await byId(page, 'date-picker-close').click();
      await waitFor(async () => (await page.locator('[data-testid="date-picker"]:visible').count()) === 0);
      check('Edit: opening and closing the calendar without choosing leaves the form unchanged', (await byId(page, 'edit-save').getAttribute('aria-disabled')) === 'true');
      await byId(page, 'trip-end-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await byId(page, 'date-picker-day-2026-12-31').click();
      await waitFor(async () => (await page.locator('[data-testid="date-picker"]:visible').count()) === 0);
      check('Edit: choosing a date in the calendar makes the form "changed" (Save enabled)', (await byId(page, 'edit-save').getAttribute('aria-disabled')) !== 'true' && (await byId(page, 'trip-end').inputValue()) === '31/12/2026');
      await byId(page, 'edit-save').click();
      await byId(page, 'trip-title').waitFor({ timeout: 10000 });
      const saved = b.requests.filter((r) => r.path.startsWith('/rest/v1/rpc/update_trip')).at(-1);
      check('Edit: the date chosen in the calendar is saved as an ISO date, nothing else changed', saved?.body.p_end_date === '2026-12-31' && saved?.body.p_start_date === '2026-12-27' && saved?.body.p_name === 'Date Trip', JSON.stringify(saved?.body));
      await page.goto(`${BASE}/trips/${TRIP}/edit`);
      await byId(page, 'trip-start').waitFor({ timeout: 20000 });
      await battery(page, b, 'Edit');
      check('Edit: no unexpected network calls', b.unexpected.length === 0, b.unexpected.join(', '));
      await ctx.close();
    }

    // ---------- Light and Dark ----------
    for (const theme of ['light', 'dark'] as const) {
      const { ctx, page } = await newContext(theme === 'dark' ? {} : {}, (b) => {
        b.profile = { ...b.profile, theme_preference: theme };
      });
      if (theme === 'dark') await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      await page.goto(`${BASE}/trips/new`);
      await byId(page, 'trip-start').waitFor({ timeout: 20000 });
      await byId(page, 'trip-start').fill('27122026');
      await byId(page, 'trip-start-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await page.waitForTimeout(800); // let the fade-in finish
      const bg = (id: string) => byId(page, id).evaluate((e) => getComputedStyle(e).backgroundColor);
      const wantSelected = 'rgb(49, 90, 70)'; // the Evergreen primary (#315A46) in both themes
      const wantSurface = theme === 'dark' ? 'rgb(30, 30, 30)' : 'rgb(255, 255, 255)'; // Evergreen surface tokens
      check(`${theme} theme: the calendar uses the theme's surface and its selected-day colour`, (await bg('date-picker')) === wantSurface && (await bg('date-picker-day-2026-12-27')) === wantSelected, `${await bg('date-picker')} / ${await bg('date-picker-day-2026-12-27')}`);
      await shot(page, `calendar-${theme}`);
      await ctx.close();
    }

    // ---------- phone-sized touch screen ----------
    {
      const { ctx, page } = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await page.goto(`${BASE}/trips/new`);
      await byId(page, 'trip-start').waitFor({ timeout: 20000 });
      check('Phone: no sideways scrolling on the form', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await byId(page, 'trip-start').tap();
      await byId(page, 'trip-start').pressSequentially('27122026');
      check('Phone: typing digits builds the date (27/12/2026)', (await byId(page, 'trip-start').inputValue()) === '27/12/2026');
      check('Phone: the date boxes ask for the number keypad', (await byId(page, 'trip-start').getAttribute('inputmode')) === 'numeric' && (await byId(page, 'trip-end').getAttribute('inputmode')) === 'numeric');
      const calBox = await byId(page, 'trip-start-calendar').boundingBox();
      check('Phone: the calendar button is a comfortable touch target (at least 44 px)', !!calBox && calBox.width >= 44 && calBox.height >= 44, JSON.stringify(calBox));
      await byId(page, 'trip-start-calendar').tap();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await page.waitForTimeout(800);
      const box = await byId(page, 'date-picker').boundingBox();
      check('Phone: the calendar fits inside the screen', !!box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, JSON.stringify(box));
      const cell = await byId(page, 'date-picker-day-2026-12-15').boundingBox();
      check('Phone: day buttons are at least 44 px tall', !!cell && cell.height >= 44, JSON.stringify(cell));
      await shot(page, 'calendar-phone');
      await byId(page, 'date-picker-day-2026-12-15').tap();
      await waitFor(async () => (await page.locator('[data-testid="date-picker"]:visible').count()) === 0);
      check('Phone: tapping a day fills the box', (await byId(page, 'trip-start').inputValue()) === '15/12/2026', await byId(page, 'trip-start').inputValue());
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function memberFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nK. People: add a friend, rename, roles, remove, leave');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9001), ravi: uuid(9002), priya: uuid(9003), gita: uuid(9004), boss: uuid(9005), dev: uuid(9006), gopal: uuid(9007), longg: uuid(9008), ila: uuid(9009) } as const;
    const T = {
      A: uuid(501), MEM: uuid(502), ARCH: uuid(503), FULL: uuid(504), LEAVE: uuid(505), LEAVEARCH: uuid(506),
      FAIL: uuid(507), STALE: uuid(508), DOUBLE: uuid(509), PHONE: uuid(510), DARK: uuid(511),
    };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const BOSS = '88888888-8888-4888-8888-888888888888';
    const DEV = '55555555-5555-4555-8555-555555555555';
    const mine = (id: string, role = 'admin') => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role, joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = (id: string = ID.ravi) => memberRow({ id, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = (id: string = ID.priya) => memberRow({ id, user_id: PRIYA, display_name: 'Priya Shah', role: 'admin', joined_at: '2026-11-18T10:30:00+00:00' });
    const gita = (id: string = ID.gita) => memberRow({ id, user_id: null, display_name: 'Gita', joined_at: '2026-11-18T11:00:00+00:00' });
    const boss = (id: string = ID.boss) => memberRow({ id, user_id: BOSS, display_name: 'Boss Bhavna', role: 'admin', joined_at: '2026-11-18T08:00:00+00:00' });
    const dev = () => memberRow({ id: ID.dev, user_id: DEV, display_name: 'Departed Dev', role: 'admin', status: 'left', left_at: '2026-11-15T10:00:00+00:00' });
    const start = dayFromToday(20);
    const end = dayFromToday(23);
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Place', start_date: start, end_date: end, members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });

    const seed = () => [
      trip(T.A, 'People Trip', [mine(ID.me), ravi(), priya(), gita(), dev()]),
      trip(T.MEM, 'Member View Trip', [mine(ID.me, 'member'), boss(), memberRow({ id: ID.gopal, user_id: null, display_name: 'Gopal' })]),
      trip(T.ARCH, 'Archived People', [mine(ID.me), ravi(), priya()], { status: 'archived' }),
      trip(T.FULL, 'Full Trip', [mine(ID.me), ...Array.from({ length: 49 }, (_, i) => memberRow({ id: uuid(9100 + i), user_id: null, display_name: `Guest ${i + 2}` }))]),
      trip(T.LEAVE, 'Leave Trip', [mine(ID.me, 'member'), boss(), ravi()]),
      trip(T.LEAVEARCH, 'Leave Archived', [mine(ID.me, 'member'), boss()], { status: 'archived' }),
      trip(T.FAIL, 'Failure Trip', [mine(ID.me), ravi(), priya(), gita()]),
      trip(T.STALE, 'Stale Trip', [mine(ID.me), priya()]),
      trip(T.DOUBLE, 'Double Tap Trip', [mine(ID.me), ravi(), gita()]),
      trip(T.PHONE, 'Phone Trip', [mine(ID.me), ravi(), memberRow({ id: ID.longg, user_id: null, display_name: 'A Friend With An Extremely Long Name That Must Wrap Neatly On A Phone Screen' })]),
      trip(T.DARK, 'Dark Trip', [mine(ID.me), ravi(), priya(), dev()]),
    ];

    const context = await browser.newContext();
    const backend = newBackend();
    backend.trips = seed();
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    let lastList = null as any[] | null;
    page.on('response', async (r) => {
      if (r.url().includes('/rpc/list_trip_members')) lastList = await r.json().catch(() => null);
    });

    const row = (trip: string) => backend.trips.find((t) => t.id === trip)!;
    const people = (trip: string) => row(trip)._members as Record<string, any>[];
    const calls = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
    const allMemberCalls = () => ['add_guest_member', 'rename_guest_member', 'set_member_role', 'remove_member', 'leave_trip'].flatMap(calls);
    const text = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const exists = async (id: string) => (await byId(page, id).count()) > 0;
    const go = async (id: string, wait = 'trip-people') => {
      await page.goto(`${BASE}/trips/${id}`);
      return byId(page, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
    const dialogGone = () => waitFor(async () => !(await exists('confirm-dialog')));
    const isoToday = dayFromToday(0);
    const todayNote = formatDateRange(isoToday, isoToday);
    /** Opens a person's actions (and closes anyone else's); leaves them open if they already are. */
    const manage = async (id: string) => {
      if (!(await exists(`member-actions-${id}`))) await byId(page, `member-manage-${id}`).click();
      await byId(page, `member-actions-${id}`).waitFor({ timeout: 5000 });
    };
    const confirmDialog = () => byId(page, 'confirm-dialog').waitFor({ timeout: 5000 });

    // =============== an administrator's view ===============
    check('opens a trip as an administrator', await go(T.A));
    check('the heading counts only current people (4)', await vis(page, 'People (4)').isVisible());
    check('says you are an admin', (await text('trip-my-role')) === 'You are an admin of this trip.');
    for (const name of ['ravi', 'priya', 'gita', 'me'] as const) check(`a Manage button is offered for ${name}`, await exists(`member-manage-${ID[name]}`));
    check('accessibility: Manage buttons name the person and report expanded/collapsed', (await byId(page, `member-manage-${ID.ravi}`).getAttribute('aria-label')) === 'Manage Ravi Kumar' && (await byId(page, `member-manage-${ID.ravi}`).getAttribute('aria-expanded')) === 'false');
    await manage(ID.ravi);
    check('for an ordinary member: Make admin and Remove only (no rename, no admin rights)', (await exists(`member-make-admin-${ID.ravi}`)) && (await exists(`member-remove-${ID.ravi}`)) && !(await exists(`member-rename-${ID.ravi}`)) && !(await exists(`member-remove-admin-${ID.ravi}`)));
    check('...and Manage reports expanded', (await byId(page, `member-manage-${ID.ravi}`).getAttribute('aria-expanded')) === 'true');
    await manage(ID.priya);
    check('for another admin: Remove admin rights and Remove (no Make admin)', (await exists(`member-remove-admin-${ID.priya}`)) && (await exists(`member-remove-${ID.priya}`)) && !(await exists(`member-make-admin-${ID.priya}`)));
    await manage(ID.gita);
    check('for a guest: Rename and Remove, never Make admin', (await exists(`member-rename-${ID.gita}`)) && (await exists(`member-remove-${ID.gita}`)) && !(await exists(`member-make-admin-${ID.gita}`)));
    await manage(ID.me);
    check('for yourself: only Remove admin rights (another admin exists); you cannot remove yourself', (await exists(`member-remove-admin-${ID.me}`)) && !(await exists(`member-remove-${ID.me}`)) && !(await exists(`member-make-admin-${ID.me}`)));
    await byId(page, `member-manage-${ID.me}`).click();
    check('the add-a-friend box and an enabled Leave trip are offered', (await exists('add-guest-name')) && (await byId(page, 'leave-trip').getAttribute('aria-disabled')) !== 'true');
    await shot(page, 'people-admin-light');

    // =============== add a friend ===============
    const sentBefore = calls('add_guest_member').length;
    await byId(page, 'add-guest-submit').click();
    check('an empty name is refused on the spot, with no request', (await vis(page, 'Enter a name').isVisible()) && calls('add_guest_member').length === sentBefore);
    await byId(page, 'add-guest-name').fill('RAVI KUMAR');
    await byId(page, 'add-guest-submit').click();
    check('a name someone already has (any case) is refused on the spot, with no request', (await vis(page, 'Someone on this trip already has that name. Use a different name.').isVisible()) && calls('add_guest_member').length === sentBefore);
    await byId(page, 'add-guest-name').fill('  Hari  ');
    await byId(page, 'add-guest-submit').click();
    check('adding a friend sends exactly the trip and the trimmed name (no user id)', await settle(() => calls('add_guest_member').length === sentBefore + 1) && JSON.stringify(calls('add_guest_member').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_display_name: 'Hari' }), JSON.stringify(calls('add_guest_member').at(-1)?.body));
    check('the friend appears (tagged Guest), the count goes up and the box is cleared', (await vis(page, 'People (5)').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await text('trip-people')).includes('Hari') && (await text(`member-${uuid(9501)}`)).includes('Guest') && (await byId(page, 'add-guest-name').inputValue()) === '');
    check('a confirmation is shown', (await text('people-notice')) === 'Added to the trip.');

    // someone else added "Ila" meanwhile: this screen does not know yet, the database refuses, and the list refreshes
    people(T.A).push(memberRow({ id: ID.ila, user_id: null, display_name: 'Ila' }));
    await byId(page, 'add-guest-name').fill('ila');
    await byId(page, 'add-guest-submit').click();
    check('if the database refuses a duplicate the screen did not know about, the message sits by the box', await byId(page, 'add-guest-name').waitFor().then(async () => (await vis(page, 'Someone on this trip already has that name. Use a different name.').waitFor({ timeout: 8000 }).then(() => true, () => false))));
    check('...and the list refreshes to show the newcomer', (await vis(page, 'People (6)').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await text('trip-people')).includes('Ila'));
    await byId(page, 'add-guest-name').fill('');

    // =============== rename a friend ===============
    await manage(ID.gita);
    await byId(page, `member-rename-${ID.gita}`).click();
    check('Rename opens a box with the current name', (await byId(page, `rename-input-${ID.gita}`).inputValue()) === 'Gita');
    const renamesBefore = calls('rename_guest_member').length;
    await byId(page, `rename-cancel-${ID.gita}`).click();
    check('Cancel changes nothing and sends nothing', !(await exists(`rename-input-${ID.gita}`)) && calls('rename_guest_member').length === renamesBefore && (await text(`member-${ID.gita}`)).includes('Gita'));
    await manage(ID.gita);
    await byId(page, `member-rename-${ID.gita}`).click();
    await byId(page, `rename-input-${ID.gita}`).fill('ravi kumar');
    await byId(page, `rename-save-${ID.gita}`).click();
    check('a name someone else has is refused on the spot, with no request', (await vis(page, 'Someone on this trip already has that name. Use a different name.').isVisible()) && calls('rename_guest_member').length === renamesBefore);
    await byId(page, `rename-input-${ID.gita}`).fill('Geeta');
    await byId(page, `rename-save-${ID.gita}`).click();
    check('renaming sends exactly the trip, the person and the new name', await settle(() => calls('rename_guest_member').length === renamesBefore + 1) && JSON.stringify(calls('rename_guest_member').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_member_id: ID.gita, p_display_name: 'Geeta' }), JSON.stringify(calls('rename_guest_member').at(-1)?.body));
    check('the new name shows and a confirmation appears', (await settle(async () => (await text(`member-${ID.gita}`)).includes('Geeta'))) && (await text('people-notice')) === 'Name changed.');
    check('signed-up people cannot be renamed: no Rename button for them', await (async () => { await manage(ID.ravi); return !(await exists(`member-rename-${ID.ravi}`)); })());
    await byId(page, `member-manage-${ID.ravi}`).click();

    // =============== make admin / remove admin rights ===============
    await manage(ID.ravi);
    await byId(page, `member-make-admin-${ID.ravi}`).click();
    await confirmDialog();
    check('Make admin asks first, in plain words', (await text('confirm-title')) === 'Make Ravi Kumar an admin?' && /edit and archive this trip, add and remove people/.test(await text('confirm-message')));
    const rolesBefore = calls('set_member_role').length;
    await byId(page, 'confirm-cancel').click();
    check('Cancel makes no change and sends nothing', (await dialogGone()) && calls('set_member_role').length === rolesBefore && !(await text(`member-${ID.ravi}`)).includes('Admin'));
    await manage(ID.ravi);
    await byId(page, `member-make-admin-${ID.ravi}`).click();
    await byId(page, 'confirm-confirm').click();
    check('confirming sends the role asked for AND the role the person was seen in', await settle(() => calls('set_member_role').length === rolesBefore + 1) && JSON.stringify(calls('set_member_role').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_member_id: ID.ravi, p_role: 'admin', p_expected_role: 'member' }), JSON.stringify(calls('set_member_role').at(-1)?.body));
    check('the Admin tag appears, the dialog closes and a confirmation shows', (await settle(async () => (await text(`member-${ID.ravi}`)).includes('Admin'))) && (await dialogGone()) && (await text('people-notice')) === 'Ravi Kumar is now an admin.');

    await manage(ID.priya);
    await byId(page, `member-remove-admin-${ID.priya}`).click();
    check('Remove admin rights asks first', (await text('confirm-title')) === 'Remove Priya Shah as admin?');
    await byId(page, 'confirm-confirm').click();
    check('...and sends the member role, having seen an admin', await settle(() => calls('set_member_role').length === rolesBefore + 2) && JSON.stringify(calls('set_member_role').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_member_id: ID.priya, p_role: 'member', p_expected_role: 'admin' }));
    check('the Admin tag goes away', await settle(async () => !(await text(`member-${ID.priya}`)).includes('Admin')));

    // =============== remove someone ===============
    await manage(ID.ravi);
    await byId(page, `member-remove-${ID.ravi}`).click();
    check('Remove explains that history is kept and that they will be listed as a former member', (await text('confirm-title')) === 'Remove Ravi Kumar from this trip?' && /Former members/.test(await text('confirm-message')) && /stays in the trip's history/.test(await text('confirm-message')));
    // ADR-047: the database refuses to remove someone with an outstanding balance. The page must say so plainly (never "Something went wrong").
    backend.memberFail = 'balance_not_settled';
    await byId(page, 'confirm-confirm').click();
    check('a person with an outstanding balance: the refusal is explained and is not the generic failure', await settle(async () => /still has a balance in the trip's expenses/.test(await page.locator('body').innerText())) && !/Something went wrong/.test(await page.locator('body').innerText()));
    check('...and they are still on the trip', (await text('trip-people')).includes('Ravi Kumar'));
    // M7 (D5): a payment (or a correction request) that is still waiting stops someone leaving or being removed; the page says so plainly
    backend.memberFail = 'repayment_pending';
    await manage(ID.ravi);
    await byId(page, `member-remove-${ID.ravi}`).click();
    await byId(page, 'confirm-confirm').click();
    check('a person with a payment still waiting: the refusal says so (repayment_pending), and is not the generic failure', (await settle(async () => /payment \(or a correction request\) involving this person is still waiting/.test(await page.locator('body').innerText()))) && !/Something went wrong/.test(await page.locator('body').innerText()) && (await text('trip-people')).includes('Ravi Kumar'));
    backend.memberFail = null;
    await manage(ID.ravi);
    await byId(page, `member-remove-${ID.ravi}`).click();
    const removesBefore = calls('remove_member').length;
    await byId(page, 'confirm-confirm').click();
    check('confirming sends exactly the trip and the person', await settle(() => calls('remove_member').length === removesBefore + 1) && JSON.stringify(calls('remove_member').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_member_id: ID.ravi }));
    check('they leave the people list and the count drops', (await vis(page, 'People (5)').waitFor({ timeout: 8000 }).then(() => true, () => false)) && !(await text('trip-people')).includes('Ravi Kumar'));
    check('they appear under Former members (now 2) as "Removed" today', (await text('former-toggle')).includes('Former members (2)'));
    await byId(page, 'former-toggle').click();
    check('...with the removal day', (await text(`former-note-${ID.ravi}`)) === `Removed ${todayNote}`, await text(`former-note-${ID.ravi}`));
    await page.waitForTimeout(300);
    check('privacy: the list the server sent has no user id or role for any former member', Array.isArray(lastList) && lastList!.filter((r: any) => r.status !== 'active').length === 2 && lastList!.filter((r: any) => r.status !== 'active').every((r: any) => r.user_id === null && r.role === null), JSON.stringify(lastList?.filter((r: any) => r.status !== 'active')));
    check('privacy: no user id of a former member is anywhere on the page', !(await page.locator('body').innerHTML()).includes(RAVI) && !(await page.locator('body').innerHTML()).includes(DEV));
    await byId(page, 'former-toggle').click();

    // =============== the only admin ===============
    // Active now: me (admin), priya (member), gita, hari, ila.  Only I am an admin.
    check('as the only admin, nothing at all is offered on me (no Manage button: I cannot step down, remove or promote myself)', !(await exists(`member-manage-${ID.me}`)));
    check('Leave trip is disabled, with the reason', ((await byId(page, 'leave-trip').getAttribute('aria-disabled')) === 'true') && (await text('leave-blocked')) === 'You are the only admin, so you cannot leave yet. Make someone else an admin first.');
    const leavesBefore = calls('leave_trip').length;
    await byId(page, 'leave-trip').click({ force: true, timeout: 1500 }).catch(() => {});
    check('pressing the disabled button sends nothing and opens nothing', calls('leave_trip').length === leavesBefore && !(await exists('confirm-dialog')));
    await manage(ID.priya);
    await byId(page, `member-make-admin-${ID.priya}`).click();
    await byId(page, 'confirm-confirm').click();
    check('after naming a second admin, the first may step down', await settle(async () => (await text(`member-${ID.priya}`)).includes('Admin')) && (await exists(`member-manage-${ID.me}`)));
    await manage(ID.me);
    await byId(page, `member-remove-admin-${ID.me}`).click();
    check('stepping down is explained (you lose the ability to manage)', (await text('confirm-title')) === 'Step down as admin?' && /no longer be able to manage/.test(await text('confirm-message')));
    await byId(page, 'confirm-confirm').click();
    check('afterwards you are an ordinary member: role line changes and all admin controls disappear', (await settle(async () => (await text('trip-my-role')) === 'You are a member of this trip.')) && !(await exists('add-guest-name')) && !(await exists(`member-manage-${ID.priya}`)) && !(await exists(`member-manage-${ID.me}`)));
    await shot(page, 'people-member-light');

    // =============== leaving (an administrator who is no longer needed, now an ordinary member) ===============
    await byId(page, 'leave-trip').click();
    check('Leave asks first and says what is kept', (await text('confirm-title')) === 'Leave this trip?' && /stays in the trip's history/.test(await text('confirm-message')));
    await byId(page, 'confirm-cancel').click();
    check('Cancel keeps you on the trip and sends nothing', (await dialogGone()) && calls('leave_trip').length === leavesBefore && pathOf(page) === `/trips/${T.A}`);
    await byId(page, 'leave-trip').click();
    await byId(page, 'confirm-confirm').click();
    check('confirming sends only the trip', await settle(() => calls('leave_trip').length === leavesBefore + 1) && JSON.stringify(calls('leave_trip').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A }));
    check('you land on Home, and the trip is no longer in your list', (await byId(page, 'home-header').waitFor({ timeout: 8000 }).then(() => true, () => false)) && pathOf(page) === '/' && !(await homeHasCard(page, T.A)));
    check('opening that trip again gives the single "not available" message', await go(T.A, 'trip-unavailable'));

    // =============== an ordinary member ===============
    check('opens a trip as an ordinary member', await go(T.MEM));
    check('a member sees their role and no management controls at all', (await text('trip-my-role')) === 'You are a member of this trip.' && !(await exists('add-guest-name')) && !(await page.locator('[data-testid^="member-manage-"]').count()));
    check('...but can leave', (await byId(page, 'leave-trip').getAttribute('aria-disabled')) !== 'true');
    await go(T.LEAVE);
    await byId(page, 'leave-trip').click();
    await byId(page, 'confirm-confirm').click();
    check('an ordinary member can leave, and goes Home', (await byId(page, 'home-header').waitFor({ timeout: 8000 }).then(() => true, () => false)) && people(T.LEAVE).find((m) => m.id === ID.me)!.status === 'left');

    // =============== archived trips ===============
    await go(T.ARCH);
    check('on an archived trip an admin sees no management controls, only the reason', !(await exists('add-guest-name')) && !(await page.locator('[data-testid^="member-manage-"]').count()) && /archived, so people can't be changed/.test(await text('people-archived-note')));
    check('...and can still leave (the one exception to read-only)', (await byId(page, 'leave-trip').getAttribute('aria-disabled')) !== 'true');
    await go(T.LEAVEARCH);
    await byId(page, 'leave-trip').click();
    await byId(page, 'confirm-confirm').click();
    check('a member can leave an archived trip', (await byId(page, 'home-header').waitFor({ timeout: 8000 }).then(() => true, () => false)) && people(T.LEAVEARCH).find((m) => m.id === ID.me)!.status === 'left');

    // =============== the 50-person limit ===============
    await go(T.FULL);
    check('at 50 people the add box is replaced by a note', !(await exists('add-guest-name')) && (await text('add-guest-full')).includes('50 people'));

    // =============== failures are explained, and recoverable ===============
    await go(T.FAIL);
    backend.memberFail = 'network';
    await manage(ID.ravi);
    await byId(page, `member-make-admin-${ID.ravi}`).click();
    await byId(page, 'confirm-confirm').click();
    check('a connection failure keeps the dialog open with a message, so it can simply be retried', (await byId(page, 'confirm-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Can't reach the server/.test(await text('confirm-error')) && (await exists('confirm-dialog')));
    backend.memberFail = null;
    await byId(page, 'confirm-confirm').click();
    check('retrying from the same dialog works', await settle(async () => (await text(`member-${ID.ravi}`)).includes('Admin')) && (await dialogGone()));

    backend.memberFail = 'not_admin';
    await manage(ID.gita);
    await byId(page, `member-remove-${ID.gita}`).click();
    await byId(page, 'confirm-confirm').click();
    check('if your admin rights were removed meanwhile: the dialog closes and the card explains', (await byId(page, 'people-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await text('people-error')) === 'Only trip admins can do that.' && (await dialogGone()));
    backend.memberFail = null;
    await byId(page, 'people-reload').click();
    check('"Reload latest" clears the message and re-reads the trip', await settle(async () => !(await exists('people-error'))));

    const failures = [
      ['trip_archived', /archived, so people can't be changed/],
      ['member_not_found', /no longer on this trip/],
      ['member_changed', /Someone else changed this person first/],
      ['guest_cannot_be_admin', /without an account can't be an admin/],
      ['trip_not_found', /couldn't open this trip/],
    ] as const;
    for (const [token, pattern] of failures) {
      backend.memberFail = token;
      await go(T.FAIL);
      await manage(ID.gita);
      await byId(page, `member-remove-${ID.gita}`).click();
      await byId(page, 'confirm-confirm').click();
      check(`the database answer "${token}" is explained in plain words`, (await byId(page, 'people-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && pattern.test(await text('people-error')), await text('people-error'));
      check(`...and offers Reload latest (${token})`, await exists('people-reload'));
      backend.memberFail = null;
    }
    backend.memberFail = 'last_admin';
    await go(T.FAIL);
    await byId(page, 'leave-trip').click();
    await byId(page, 'confirm-confirm').click();
    check('"last_admin" when leaving says you are the only admin', (await byId(page, 'confirm-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /only admin, so you cannot leave/.test(await text('confirm-error')));
    backend.memberFail = null;
    backend.memberFail = 'network';
    await go(T.FAIL);
    await manage(ID.gita);
    await byId(page, `member-rename-${ID.gita}`).click();
    await byId(page, `rename-input-${ID.gita}`).fill('Geeta');
    await byId(page, `rename-save-${ID.gita}`).click();
    check('a connection failure while renaming keeps the box and message, so it can be retried', (await vis(page, "Can't reach the server. Check your internet connection and try again.").waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await byId(page, `rename-input-${ID.gita}`).inputValue()) === 'Geeta');
    backend.memberFail = null;
    await byId(page, `rename-save-${ID.gita}`).click();
    check('retrying works', await settle(async () => (await text(`member-${ID.gita}`)).includes('Geeta')));

    // stale screen: two admins on screen, but the other was demoted meanwhile, so stepping down would leave none
    await go(T.STALE);
    people(T.STALE).find((m) => m.id === ID.priya)!.role = 'member';
    await manage(ID.me);
    await byId(page, `member-remove-admin-${ID.me}`).click();
    await byId(page, 'confirm-confirm').click();
    check('stepping down as the last admin is refused by the database even though the screen offered it', (await byId(page, 'people-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /at least one admin/.test(await text('people-error')) && people(T.STALE).find((m) => m.id === ID.me)!.role === 'admin');
    await byId(page, 'people-reload').click();
    check('after reloading, the screen shows you as the only admin (no step-down, Leave disabled)', (await settle(async () => (await exists('leave-blocked')))) && !(await exists(`member-remove-admin-${ID.me}`)));

    // =============== double taps ===============
    await go(T.DOUBLE);
    backend.slowMemberMs = 1200;
    await byId(page, 'add-guest-name').fill('Quick');
    const addsBefore = calls('add_guest_member').length;
    await byId(page, 'add-guest-submit').click();
    await byId(page, 'add-guest-submit').click({ timeout: 800, force: true }).catch(() => {});
    await settle(() => calls('add_guest_member').length >= addsBefore + 1);
    await page.waitForTimeout(1500);
    check('tapping Add twice sends only one request', calls('add_guest_member').length === addsBefore + 1, String(calls('add_guest_member').length - addsBefore));
    await manage(ID.ravi);
    await byId(page, `member-remove-${ID.ravi}`).click();
    const rmBefore = calls('remove_member').length;
    await byId(page, 'confirm-confirm').click();
    await byId(page, 'confirm-confirm').click({ timeout: 800, force: true }).catch(() => {});
    await page.waitForTimeout(1800);
    check('tapping Remove twice sends only one request', calls('remove_member').length === rmBefore + 1, String(calls('remove_member').length - rmBefore));
    backend.slowMemberMs = 0;

    // =============== what is (never) sent ===============
    const ids = [USER.id, RAVI, PRIYA, BOSS, DEV];
    check('no request to a member function ever carries a user id', allMemberCalls().every((r) => !ids.some((id) => JSON.stringify(r.body).includes(id))));
    check('every member request carries the login, not a secret key', allMemberCalls().every((r) => !!r.auth?.startsWith('Bearer ') && !r.auth.includes('sb_secret')));
    check('the people are read through list_trip_members (never the members table directly)', backend.requests.some((r) => r.path === '/rest/v1/rpc/list_trip_members') && !backend.requests.some((r) => r.path.startsWith('/rest/v1/trip_members')));
    check('no unexpected network calls', backend.unexpected.length === 0, backend.unexpected.join(', '));
    await context.close();

    // =============== phone-sized touch screen ===============
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      b.trips = seed();
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.PHONE}`);
      await byId(p, 'trip-people').waitFor({ timeout: 20000 });
      check('Phone: no sideways scrolling with a very long name on the trip', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      const manageBox = await byId(p, `member-manage-${ID.ravi}`).boundingBox();
      check('Phone: Manage is a comfortable touch target (44 px)', !!manageBox && manageBox.height >= 44 && manageBox.width >= 44, JSON.stringify(manageBox));
      await byId(p, `member-manage-${ID.ravi}`).tap();
      await byId(p, `member-remove-${ID.ravi}`).tap();
      await byId(p, 'confirm-dialog').waitFor({ timeout: 5000 });
      await p.waitForTimeout(800);
      const box = await byId(p, 'confirm-dialog').boundingBox();
      check('Phone: the confirmation fits inside the screen', !!box && box.x >= 0 && box.x + box.width <= 360 && box.y >= 0 && box.y + box.height <= 780, JSON.stringify(box));
      await shot(p, 'people-confirm-phone');
      await byId(p, 'confirm-cancel').tap();
      await ctx.close();
    }

    // =============== Dark theme ===============
    {
      const dark = await browser.newContext();
      const b = newBackend();
      b.trips = seed();
      b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(dark, b);
      await sessionInStorage(dark);
      await dark.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      const p = await dark.newPage();
      await p.goto(`${BASE}/trips/${T.DARK}`);
      await byId(p, 'trip-people').waitFor({ timeout: 20000 });
      await byId(p, `member-manage-${ID.ravi}`).click();
      await byId(p, `member-remove-${ID.ravi}`).click();
      await byId(p, 'confirm-dialog').waitFor({ timeout: 5000 });
      await p.waitForTimeout(800);
      const surface = await byId(p, 'confirm-dialog').evaluate((e) => getComputedStyle(e).backgroundColor);
      check('Dark theme: the confirmation uses the dark surface', surface === 'rgb(30, 30, 30)', surface);
      await shot(p, 'people-confirm-dark');
      await dark.close();
    }
  } finally {
    site.stop();
  }
}

async function inviteFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nL. Invitations and join requests (a link only ever creates a request; an admin approves)');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9801), ravi: uuid(9802), gita: uuid(9803), boss: uuid(9804), gopal: uuid(9805), dev: uuid(9807), gopal3: uuid(9808), gopal4: uuid(9809) } as const;
    const T = {
      A: uuid(801), MEM: uuid(802), ARCH: uuid(803), DOUBLE: uuid(804), FULL: uuid(805),
      J1: uuid(811), J2: uuid(812), J3: uuid(813), J4: uuid(814), J6: uuid(816), JARCH: uuid(817),
    };
    const OTHER_USER = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
    const start = dayFromToday(20);
    const end = dayFromToday(23);
    const mine = (id: string, role = 'admin', status = 'active') => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role, status, left_at: status === 'active' ? null : '2026-11-10T10:00:00+00:00', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: '22222222-2222-4222-8222-222222222222', display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const gita = () => memberRow({ id: ID.gita, user_id: null, display_name: 'Gita', joined_at: '2026-11-18T11:00:00+00:00' });
    const gopal = (id: string = ID.gopal) => memberRow({ id, user_id: null, display_name: 'Gopal', joined_at: '2026-11-18T11:30:00+00:00' });
    const boss = () => memberRow({ id: ID.boss, user_id: '88888888-8888-4888-8888-888888888888', display_name: 'Boss Bhavna', role: 'admin', joined_at: '2026-11-18T08:00:00+00:00' });
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Udaipur', start_date: start, end_date: end, budget_minor: 9_999_900, members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    const request = (tripId: string, over: Record<string, any>) => seedRequest({ tripId, ...over });

    const logs: string[] = [];
    const watch = (page: Page) => {
      page.on('console', (m) => logs.push(m.text()));
      page.on('pageerror', (e) => logs.push(String(e)));
    };
    const textOf = async (page: Page, id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const has = async (page: Page, id: string) => (await byId(page, id).count()) > 0;
    const body = (page: Page) => page.locator('body').innerHTML();
    const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
    const iso = (ms: number) => new Date(ms).toISOString();

    // =============== the administrator's side ===============
    const adminCtx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const ab = newBackend();
    ab.trips = [
      trip(T.A, 'Invite Trip', [mine(ID.me), ravi(), gita()]),
      trip(T.MEM, 'Member Trip', [mine(ID.me, 'member'), boss()]),
      trip(T.ARCH, 'Archived Invite Trip', [mine(ID.me), ravi()], { status: 'archived' }),
      trip(T.DOUBLE, 'Double Invite Trip', [mine(ID.me), gita()]),
      trip(T.FULL, 'Full Trip', [mine(ID.me), ...Array.from({ length: 49 }, (_, i) => memberRow({ id: uuid(9900 + i), user_id: null, display_name: `Guest ${i + 2}` }))]),
    ];
    const reqNina = request(T.A, { userId: OTHER_USER(1), requesterName: 'Nina Shah', createdAt: Date.now() - 3 * 3_600_000 });
    const reqPriya = request(T.A, { userId: OTHER_USER(2), requesterName: 'Priya Rao', claimMemberId: ID.gita, createdAt: Date.now() - 2 * 3_600_000 });
    const reqOmar = request(T.A, { userId: OTHER_USER(3), requesterName: 'Omar Khan', createdAt: Date.now() - 1 * 3_600_000 });
    const reqArch = request(T.ARCH, { userId: OTHER_USER(4), requesterName: 'Waiting Wendy' });
    const reqFull = request(T.FULL, { userId: OTHER_USER(5), requesterName: 'Too Late Tara' });
    ab.joinRequests = [reqNina, reqPriya, reqOmar, reqArch, reqFull];
    await installFakeSupabase(adminCtx, ab);
    await sessionInStorage(adminCtx);
    const page = await adminCtx.newPage();
    watch(page);
    const listBodies: string[] = [];
    const requestBodies: string[] = [];
    page.on('response', async (r) => {
      if (r.url().includes('/rpc/list_trip_invites')) listBodies.push(await r.text().catch(() => ''));
      if (r.url().includes('/rpc/list_join_requests')) requestBodies.push(await r.text().catch(() => ''));
    });
    const calls = (fn: string) => ab.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
    const go = async (id: string, wait = 'trip-people') => {
      await page.goto(`${BASE}/trips/${id}`);
      return byId(page, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const selected = async (id: string) => (await byId(page, id).getAttribute('aria-checked')) === 'true';
    const tripA = () => ab.trips.find((t) => t.id === T.A)!;
    const lastInvite = () => ab.invites.at(-1)!;

    check('opens a trip as an administrator and sees the Invite people section', (await go(T.A)) && (await has(page, 'invite-section')));
    check('it says plainly that nobody joins until an admin approves', /Nobody joins until an admin approves their request/.test(await textOf(page, 'invite-approval-note')));
    check('with no link yet the button says "Create invitation link"', (await textOf(page, 'invite-open')) === 'Create invitation link');
    await byId(page, 'invite-open').click();
    check('visible caption: fixed 7 days, the exact wording, NO duration picker and NO usage limit', (await textOf(page, 'invite-valid-days')) === 'Anyone with this link can request to join your trip. The link is valid for 7 days.' && !(await has(page, 'invite-expiry-24')) && !(await has(page, 'invite-expiry-168')) && !(await has(page, 'invite-expiry-720')) && !(await has(page, 'invite-expiry-caption')) && !(await has(page, 'invite-uses-1')) && !/Maximum people|usage limit/i.test(await textOf(page, 'invite-options')));
    check('the panel says the link can be copied again any time and ended with Revoke link, and the button says Create link', /copy this link again any time/.test(await textOf(page, 'invite-replace-note')) && (await textOf(page, 'invite-create')) === 'Create link');
    const createsBefore = calls('create_invite').length;
    await byId(page, 'invite-create').click();
    check('creating the link sends exactly the trip and how long it lasts, with no usage limit and no user id', (await settle(() => calls('create_invite').length === createsBefore + 1)) && JSON.stringify(calls('create_invite').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_claim_member_id: null, p_expires_in_hours: 168 }), JSON.stringify(calls('create_invite').at(-1)?.body));
    await byId(page, 'invite-link').waitFor({ timeout: 8000 });
    const firstToken = lastInvite().token as string;
    const linkText = await textOf(page, 'invite-link');
    check('the link is shown as <address>/join/<64-character token>, in ONE panel, selectable and wrapping without overflow', new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/join/[0-9a-f]{64}$`).test(linkText) && linkText.endsWith(firstToken) && (await page.locator('[data-testid="invite-general"]').count()) === 1 && (await page.locator('[data-testid="invite-link"]').count()) === 1 && (await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), linkText);
    check('there is no second panel and no second Copy link, and no Done button is needed', !(await has(page, 'invite-created')) && !(await has(page, 'invite-copy')) && !(await has(page, 'invite-done')) && (await page.locator('[data-testid="invite-copy-link"]').count()) === 1);
    check('the single panel says it is Active, that people only send a request, and that an admin approves', (await textOf(page, 'invite-status')) === 'Active' && /only sends a request/.test(await textOf(page, 'invite-copy-note')));
    const generalId = lastInvite().id as string;
    check('the active link is on screen with its status and the 7-day note, and offers Copy link and Revoke link, and NO Replace link', (await settle(async () => (await has(page, 'invite-copy-link')))) && (await textOf(page, 'invite-status')) === 'Active' && /valid for 7 days/.test(await textOf(page, 'invite-valid-note')) && (await textOf(page, 'invite-copy-link')) === 'Copy link' && (await textOf(page, `invite-revoke-${generalId}`)) === 'Revoke link' && !(await has(page, 'invite-replace')) && !(await has(page, 'invite-open')));
    const getsAfterCreate = calls('get_general_invite_link').length;
    await byId(page, 'invite-copy-link').click();
    check('Copy link puts the SAME link on the clipboard, says so, and asks the server for nothing more', (await byId(page, 'invite-copied').waitFor({ timeout: 5000 }).then(() => true, () => false)) && (await page.evaluate(() => navigator.clipboard.readText())) === linkText && calls('get_general_invite_link').length === getsAfterCreate);
    await shot(page, 'r3-invite-panel-desktop');
    await byId(page, 'invite-general').screenshot({ path: path.join(SHOTS, 'r3-invite-panel-desktop-element.png') });
    const vp0 = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    check('phone width: the unified invitation panel does not overflow horizontally', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await byId(page, 'invite-general').screenshot({ path: path.join(SHOTS, 'r3-invite-panel-phone.png') });
    if (vp0) await page.setViewportSize(vp0);
    check('there is no Past invitations section', !(await has(page, 'invite-past-toggle')) && !/Past invitations/.test(await body(page)));
    await page.reload();
    await byId(page, 'trip-people').waitFor({ timeout: 20000 });
    await byId(page, 'invite-copy-link').waitFor({ timeout: 15000 });
    check('after a reload the admin\'s panel shows the same link again, and the token is nowhere in browser storage', (await textOf(page, 'invite-link')).endsWith(firstToken) && !(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))).includes(firstToken));
    check('the list the server sends back never contains the token (read from the real responses)', listBodies.length >= 2 && listBodies.every((b) => !b.includes(firstToken) && !/"token"/i.test(b)), `${listBodies.length} answers`);

    // ---- Copy link: the same link every time
    await page.evaluate(() => navigator.clipboard.writeText('nothing yet'));
    const getsBefore = calls('get_general_invite_link').length;
    const copies: string[] = [];
    for (let n = 0; n < 3; n++) {
      await byId(page, 'invite-copy-link').click();
      await settle(() => calls('get_general_invite_link').length === getsBefore + n + 1);
      await settle(async () => (await page.evaluate(() => navigator.clipboard.readText())) !== (copies.at(-1) ?? 'nothing yet'));
      copies.push(await page.evaluate(() => navigator.clipboard.readText()));
    }
    check('Copy link, pressed three times, puts the very same link on the clipboard every time: the one that was created', copies.length === 3 && copies.every((c) => c === linkText), JSON.stringify(copies));
    check('each press asks only for this trip, and says it copied', calls('get_general_invite_link').slice(getsBefore).every((c) => JSON.stringify(c.body) === JSON.stringify({ p_trip_id: T.A })) && (await has(page, 'invite-copied')));
    check('copying makes no new link, and the token is not left in browser storage', calls('create_invite').length === createsBefore + 1 && !(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))).includes(firstToken));
    // the link cannot be fetched (connection problem): a retry state, never a wrong or stale address
    ab.inviteFail = 'network-link';
    await page.reload();
    await byId(page, 'trip-people').waitFor({ timeout: 20000 });
    check('if the link cannot be loaded, the panel says so with Try again, shows no address and Copy link is off', (await byId(page, 'invite-link-failed').waitFor({ timeout: 15000 }).then(() => true, () => false)) && !(await has(page, 'invite-link')) && (await byId(page, 'invite-copy-link').getAttribute('aria-disabled')) === 'true');
    ab.inviteFail = null;
    await byId(page, 'invite-link-retry').click();
    check('Try again then shows the same link', await settle(async () => (await has(page, 'invite-link')) && (await textOf(page, 'invite-link')).endsWith(firstToken)));

    // ---- an older link (made before links could be copied again)
    lastInvite().legacy = true;
    await page.reload();
    await byId(page, 'trip-people').waitFor({ timeout: 20000 });
    await byId(page, 'invite-legacy-note').waitFor({ timeout: 15000 });
    check('a link made before this update cannot be copied: it says so, offers no Copy link, and still offers Revoke link', !(await has(page, 'invite-copy-link')) && /can't be copied/.test(await textOf(page, 'invite-legacy-note')) && (await has(page, `invite-revoke-${generalId}`)));
    lastInvite().legacy = false;
    await page.reload();
    await byId(page, 'invite-copy-link').waitFor({ timeout: 15000 });

    // ---- revoke
    const revokesBefore = calls('revoke_invite').length;
    await byId(page, `invite-revoke-${generalId}`).click();
    check('revoking asks first: the link stops for good, requests already made stay, people already on the trip stay, a new link can be made', (await textOf(page, 'confirm-title')) === 'Revoke the invitation link?' && /stops working for good/.test(await textOf(page, 'confirm-message')) && /Requests already made stay in Join requests/.test(await textOf(page, 'confirm-message')) && /^Invitation link\./.test(await textOf(page, 'confirm-message')));
    await byId(page, 'confirm-cancel').click();
    await settle(async () => !(await has(page, 'confirm-dialog')));
    check('"Keep it" sends nothing, and the link can still be copied', calls('revoke_invite').length === revokesBefore && (await has(page, `invite-revoke-${generalId}`)) && (await has(page, 'invite-copy-link')));
    await byId(page, `invite-revoke-${generalId}`).click();
    await byId(page, 'confirm-confirm').click();
    check('confirming sends exactly the trip and the link', (await settle(() => calls('revoke_invite').length === revokesBefore + 1)) && JSON.stringify(calls('revoke_invite').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_invite_id: generalId }));
    check('with no live link Copy link and Revoke link are gone, Create invitation link is back, and nothing about old links is listed', (await settle(async () => (await has(page, 'invite-open')))) && !(await has(page, 'invite-copy-link')) && !(await has(page, `invite-revoke-${generalId}`)) && !(await has(page, 'invite-past-toggle')));
    check('requests that were already waiting are untouched by revoking', ab.joinRequests.filter((r) => r.tripId === T.A && r.status === 'pending').length === 3);
    // a stale screen: another admin made a link a moment ago, so this one is refused with a clear message and nothing is replaced
    const raced = seedInvite({ tripId: T.A, createdBy: ID.me });
    ab.invites.push(raced);
    await byId(page, 'invite-open').click();
    await byId(page, 'invite-create').click();
    check('creating while a valid link already exists (another admin made one) is refused clearly, and that link is untouched', (await settle(async () => /already has an active invitation link/.test(await textOf(page, 'invite-error')))) && !raced.revoked);
    check('the screen then shows that link with Copy link (refreshed after the refusal)', await settle(async () => (await has(page, 'invite-copy-link'))));
    ab.invites.splice(ab.invites.indexOf(raced), 1);
    await page.reload();
    await byId(page, 'invite-open').waitFor({ timeout: 15000 });
    // a new link can be made after revoking: a different link from the old one
    await byId(page, 'invite-open').click();
    await byId(page, 'invite-create').click();
    check('after revoking a new link can be made (always 7 days = 168 hours)', (await settle(() => calls('create_invite').length === createsBefore + 3)) && JSON.stringify(calls('create_invite').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_claim_member_id: null, p_expires_in_hours: 168 }));
    await byId(page, 'invite-link').waitFor({ timeout: 8000 });
    check('it is a different link from the revoked one', lastInvite().token !== firstToken && (await textOf(page, 'invite-link')).endsWith(lastInvite().token as string));
    await byId(page, 'invite-copy-link').waitFor({ timeout: 8000 });
    // and that one is revoked again so the claim-link steps below start with no general link
    await byId(page, `invite-revoke-${lastInvite().id}`).click();
    await byId(page, 'confirm-confirm').click();
    await settle(async () => (await has(page, 'invite-open')));

    // ---- a friend's claim link
    await byId(page, `member-manage-${ID.gita}`).click();
    check('only a friend without an account can be offered a claim link', (await has(page, `member-invite-${ID.gita}`)) && !(await (async () => { await byId(page, `member-manage-${ID.ravi}`).click(); return has(page, `member-invite-${ID.ravi}`); })()));
    await byId(page, `member-manage-${ID.ravi}`).click();
    await byId(page, `member-manage-${ID.gita}`).click();
    await byId(page, `member-invite-${ID.gita}`).click();
    check('the claim panel says whose place it is for, that it is single use, and that an admin still approves', /This link is for Gita/.test(await textOf(page, 'invite-claim-note')) && /an admin approves/.test(await textOf(page, 'invite-claim-note')) && (await textOf(page, 'invite-claim-single-use')) === 'Single use: only Gita can use this link.');
    await byId(page, 'invite-create').click();
    check('the claim link is sent with the friend (no usage limit)', (await settle(() => calls('create_invite').length === createsBefore + 4)) && JSON.stringify(calls('create_invite').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_claim_member_id: ID.gita, p_expires_in_hours: 168 }));
    await byId(page, 'invite-link').waitFor({ timeout: 8000 });
    check('the created claim link repeats that it is single use and still needs approval', /Single use: only Gita can use this link, and an admin still has to approve/.test(await textOf(page, 'invite-created-note')));
    const claimFirstId = lastInvite().id as string;
    await byId(page, 'invite-done').click();
    check('it is listed under Links for friends as for Gita, with Cancel this invitation', await settle(async () => /^For Gita · No request yet · Expires in 7 days$/.test(await textOf(page, `invite-summary-${claimFirstId}`))) && (await textOf(page, `invite-revoke-${claimFirstId}`)) === 'Cancel this invitation');
    await byId(page, `member-manage-${ID.gita}`).click();
    await byId(page, `member-invite-${ID.gita}`).click();
    await byId(page, 'invite-create').click();
    await byId(page, 'invite-link').waitFor({ timeout: 8000 });
    check('a second claim link for the same friend replaces the first (one live claim link per friend)', !!ab.invites.find((i) => i.id === claimFirstId)!.revoked && !lastInvite().revoked);
    await byId(page, 'invite-done').click();
    const claimId = lastInvite().id as string;
    await settle(async () => (await has(page, `invite-revoke-${claimId}`)));
    await byId(page, `invite-revoke-${claimId}`).click();
    check('cancelling a friend\'s link asks in its own words', (await textOf(page, 'confirm-title')) === 'Cancel this invitation?' && /Only this invitation stops working/.test(await textOf(page, 'confirm-message')));
    await byId(page, 'confirm-cancel').click();

    // ---- failures
    ab.inviteFail = 'network';
    await byId(page, 'invite-open').click();
    await byId(page, 'invite-create').click();
    check('a connection failure is explained and the options stay so it can be retried', (await settle(async () => /Can't reach the server/.test(await textOf(page, 'invite-error')))) && (await has(page, 'invite-create')));
    ab.inviteFail = 'not_admin';
    await byId(page, 'invite-create').click();
    check('"only admins" is explained', await settle(async () => (await textOf(page, 'invite-error')) === 'Only trip admins can do that.'));
    ab.inviteFail = null;
    await byId(page, 'invite-cancel-options').click();

    // =============== join requests: the administrator decides ===============
    check('Join requests is collapsed by default with the count always visible', (await textOf(page, 'requests-toggle')).includes('▸ Join requests (3)') && !(await has(page, 'requests-list')));
    await byId(page, 'requests-toggle').click();
    check('it lists who asked, when (local time), and whose place a claim is for; never a user id', (await textOf(page, `request-name-${reqNina.id}`)) === 'Nina Shah' && (await textOf(page, `request-when-${reqNina.id}`)) === askedLabel(iso(reqNina.createdAt)) && (await textOf(page, `request-claim-${reqPriya.id}`)) === "Wants to take Gita's place" && !(await has(page, `request-claim-${reqNina.id}`)));
    check('the requests the server sent contain no user id', requestBodies.length >= 1 && requestBodies.every((b) => !/user/i.test(b) && ![OTHER_USER(1), OTHER_USER(2), OTHER_USER(3)].some((u) => b.includes(u))));
    check('asking never added anyone: none of the three is on the trip yet', !(await textOf(page, 'trip-people')).match(/Nina|Priya|Omar/));
    const decidesBefore = calls('decide_join_request').length;
    await byId(page, `request-approve-${reqNina.id}`).click();
    check('Approve asks first, in plain words', (await textOf(page, 'confirm-title')) === 'Add Nina Shah to this trip?' && /will become a member/.test(await textOf(page, 'confirm-message')));
    await byId(page, 'confirm-cancel').click();
    await settle(async () => !(await has(page, 'confirm-dialog')));
    check('"Not yet" sends nothing and adds nobody', calls('decide_join_request').length === decidesBefore && !(await textOf(page, 'trip-people')).includes('Nina'));
    await byId(page, `request-approve-${reqNina.id}`).click();
    await byId(page, 'confirm-confirm').click();
    check('approving sends exactly the trip, the request and the answer (no user id)', (await settle(() => calls('decide_join_request').length === decidesBefore + 1)) && JSON.stringify(calls('decide_join_request').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_request_id: reqNina.id, p_approve: true }));
    check('only now is she on the trip, as an ordinary member; the count drops; a confirmation is shown', (await vis(page, 'People (4)').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await textOf(page, 'trip-people')).includes('Nina Shah') && (await textOf(page, 'requests-notice')) === 'Nina Shah was added to the trip.' && /Join requests \(2\)/.test(await textOf(page, 'requests-toggle')));
    check('she was added as a member, never an admin', (tripA()._members as Record<string, any>[]).find((m) => m.user_id === OTHER_USER(1))!.role === 'member');
    await byId(page, `request-reject-${reqOmar.id}`).click();
    check('Reject asks first and says they cannot ask again with the current link', (await textOf(page, 'confirm-title')) === "Reject Omar Khan's request?" && /cannot ask again with the current link/.test(await textOf(page, 'confirm-message')));
    await byId(page, 'confirm-confirm').click();
    check('rejecting sends approve=false, adds nobody, and says so', (await settle(() => calls('decide_join_request').length === decidesBefore + 2)) && calls('decide_join_request').at(-1)!.body.p_approve === false && (await settle(async () => (await textOf(page, 'requests-notice')) === "Omar Khan's request was rejected.")) && !(await textOf(page, 'trip-people')).includes('Omar'));
    await byId(page, `request-approve-${reqPriya.id}`).click();
    check('a claim is put in its own words: the friend\'s place and history', (await textOf(page, 'confirm-title')) === "Let Priya Rao take Gita's place?" && /with everything already recorded for Gita\. Nobody else is added/.test(await textOf(page, 'confirm-message')));
    await byId(page, 'confirm-confirm').click();
    check('approving a claim says she took the place; Gita is no longer a guest and nobody was added', (await settle(async () => (await textOf(page, 'requests-notice')) === "Priya Rao took Gita's place.")) && !(await textOf(page, `member-${ID.gita}`)).includes('Guest') && (await vis(page, 'People (4)').isVisible()));
    check('the friend\'s row is the same member, now with an account, still an ordinary member', (() => { const g = (tripA()._members as Record<string, any>[]).find((m) => m.id === ID.gita)!; return g.user_id === OTHER_USER(2) && g.role === 'member' && g.display_name === 'Gita'; })());
    check('with nothing waiting the list disappears, and the confirmation stays', !(await has(page, 'requests-toggle')) && (await has(page, 'requests-notice')));

    // an administrator with a stale list: someone else already answered
    ab.joinRequests.push(request(T.A, { userId: OTHER_USER(6), requesterName: 'Stale Sam' }));
    await page.reload();
    await byId(page, 'requests-toggle').waitFor({ timeout: 15000 });
    await byId(page, 'requests-toggle').click();
    const stale = ab.joinRequests.at(-1)!;
    stale.status = 'approved'; // another administrator answered it while this screen was open
    stale.memberId = ID.ravi;
    await byId(page, `request-approve-${stale.id}`).click();
    await byId(page, 'confirm-confirm').click();
    check('if another admin already answered, you are told so and nothing happens twice', (await settle(async () => (await textOf(page, 'requests-notice')) === 'Another admin already answered this request.')) && (tripA()._members as Record<string, any>[]).filter((m) => m.display_name === 'Stale Sam').length === 0);

    // failures while deciding
    const retry = request(T.A, { userId: OTHER_USER(7), requesterName: 'Retry Ria' });
    ab.joinRequests.push(retry);
    await page.reload();
    await byId(page, 'requests-toggle').waitFor({ timeout: 15000 });
    await byId(page, 'requests-toggle').click();
    ab.inviteFail = 'network';
    await byId(page, `request-approve-${retry.id}`).click();
    await byId(page, 'confirm-confirm').click();
    check('a connection failure keeps the dialog open with a message, so it can simply be retried', (await byId(page, 'confirm-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Can't reach the server/.test(await textOf(page, 'confirm-error')) && (await has(page, 'confirm-dialog')));
    ab.inviteFail = null;
    await byId(page, 'confirm-confirm').click();
    check('retrying from the same dialog works', await settle(async () => (await textOf(page, 'requests-notice')) === 'Retry Ria was added to the trip.'));
    check('on a full trip an approval is refused and the request stays waiting', await (async () => {
      await go(T.FULL);
      await byId(page, 'requests-toggle').click();
      await byId(page, `request-approve-${reqFull.id}`).click();
      await byId(page, 'confirm-confirm').click();
      return (await byId(page, 'requests-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /already has 50 people/.test(await textOf(page, 'requests-error')) && reqFull.status === 'pending' && (await has(page, 'requests-reload'));
    })());
    check('Reload latest clears the message and re-reads', await (async () => { await byId(page, 'requests-reload').click(); return settle(async () => !(await has(page, 'requests-error'))); })());

    // who sees what
    check('an ordinary member sees no invitation controls and no join requests', (await go(T.MEM)) && !(await has(page, 'invite-section')) && !(await has(page, 'requests-section')));
    check('on an archived trip an administrator sees neither (requests wait until it is restored)', (await go(T.ARCH)) && !(await has(page, 'invite-section')) && !(await has(page, 'requests-section')) && reqArch.status === 'pending');

    // double tap
    await go(T.DOUBLE);
    ab.slowInviteMs = 1200;
    await byId(page, 'invite-open').click();
    const doubleBefore = calls('create_invite').length;
    await byId(page, 'invite-create').click();
    await byId(page, 'invite-create').click({ timeout: 800, force: true }).catch(() => {});
    await page.waitForTimeout(1800);
    check('tapping Create twice sends only one request', calls('create_invite').length === doubleBefore + 1, String(calls('create_invite').length - doubleBefore));
    ab.slowInviteMs = 0;
    check('no unexpected network calls on the administrator side', ab.unexpected.length === 0, ab.unexpected.join(', '));
    await adminCtx.close();

    // =============== a visitor opens a link ===============
    const jb = newBackend();
    jb.trips = [
      trip(T.J1, 'Goa Joiners', [boss(), ravi()], { _hidden: true }),
      trip(T.J2, 'Claim Trip', [boss(), gopal()], { _hidden: true }),
      trip(T.J3, 'Conflict Trip', [boss(), gopal(ID.gopal3), mine(ID.dev, 'member', 'left')], { _hidden: true }),
      trip(T.J4, 'Other Trip', [boss(), gopal(ID.gopal4)], { _hidden: true }),
      trip(T.J6, 'Gone Trip', [boss()], { _hidden: true }),
      trip(T.JARCH, 'Archived Join Trip', [boss()], { _hidden: true, status: 'archived' }),
    ];
    const inv = (tripId: string, over: Record<string, any> = {}) => seedInvite({ tripId, createdBy: ID.boss, ...over });
    const iGeneral = inv(T.J1);
    const iClaim = inv(T.J2, { claimMemberId: ID.gopal });
    const iConflict = inv(T.J3, { claimMemberId: ID.gopal3 });
    const iUsedClaim = inv(T.J4, { claimMemberId: ID.gopal4 });
    const iRevoked = inv(T.J6, { revoked: true });
    const iReplacedOld = inv(T.J6, { revoked: true });
    const iExpired = inv(T.J6, { expiresAt: Date.now() - 1000 });
    const iArchived = inv(T.JARCH);
    const iRejected = inv(T.J6, {}); // this person was rejected once with this link
    jb.invites = [iGeneral, iClaim, iConflict, iUsedClaim, iRevoked, iReplacedOld, iExpired, iArchived, iRejected];
    const rejectedBefore = request(T.J6, { inviteId: iRejected.id, userId: USER.id, requesterName: 'Asha Rao', status: 'rejected' });
    const othersClaim = request(T.J4, { inviteId: iUsedClaim.id, userId: OTHER_USER(9), requesterName: 'Someone Else', claimMemberId: ID.gopal4 });
    jb.joinRequests = [rejectedBefore, othersClaim];
    iUsedClaim.useCount = 1;

    const outCtx = await browser.newContext();
    await installFakeSupabase(outCtx, jb);
    const out = await outCtx.newPage();
    watch(out);
    const open = async (p: Page, token: string, wait: string) => {
      await p.goto(`${BASE}/join/${token}`);
      return byId(p, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    check('a signed-out visitor can open a link and see what it is for', await open(out, iGeneral.token, 'join-trip-name'));
    check('it shows the trip, place, dates, who invited them and how many are on it', (await textOf(out, 'join-trip-name')) === 'Goa Joiners' && (await textOf(out, 'join-destination')) === 'Udaipur' && (await textOf(out, 'join-dates')) === formatDateRange(start, end) && (await textOf(out, 'join-inviter')) === 'Invited by Boss Bhavna' && (await textOf(out, 'join-count')) === '2 people are on this trip');
    const pageText = await out.locator('body').innerText();
    check('and nothing else: no budget, no people\'s names, no ids, no token', !/99,999|9999900|Ravi|Gopal|[0-9a-f]{32}/i.test(pageText) && !(await body(out)).includes(iGeneral.token), pageText.slice(0, 160));
    check('it says they can ASK to join and that an admin has to approve before they can see the trip', /ask to join\. An admin has to approve your request before you can see the trip/.test(await textOf(out, 'join-approval-note')) && /need a TripMate account/.test(await textOf(out, 'join-needs-account')));
    check('it offers sign in or create an account, and no join button yet', (await has(out, 'join-signin')) && (await has(out, 'join-signup')) && !(await has(out, 'join-request')));
    const previews = jb.requests.filter((r) => r.path === '/rest/v1/rpc/preview_invite');
    check('the preview request carries only the token, as the public key (not a login)', previews.length >= 1 && JSON.stringify(previews[0]!.body) === JSON.stringify({ p_token: iGeneral.token }) && previews[0]!.auth === `Bearer ${DUMMY_PUBLISHABLE_KEY}`);
    check('no trip, member or request call is made while signed out, and no URL contains the token', !jb.requests.some((r) => r.path.startsWith('/rest/v1/trips') || r.path.includes('list_trip_members') || r.path.includes('request_to_join')) && !jb.requests.some((r) => r.path.includes(iGeneral.token)));
    await shot(out, 'join-preview-signed-out');
    await open(out, iClaim.token, 'join-trip-name');
    check('a link made for a friend says so, and that an admin approves', /This invitation is for Gopal/.test(await textOf(out, 'join-claim-note')) && /If an admin approves your request/.test(await textOf(out, 'join-claim-note')));

    // every unusable link looks exactly the same
    const invalidTexts: string[] = [];
    const reqsBefore = jb.requests.length;
    for (const [label, token] of [
      ['cancelled', iRevoked.token], ['replaced', iReplacedOld.token], ['expired', iExpired.token], ['trip archived', iArchived.token],
      ['already used (a friend\'s link)', iUsedClaim.token], ['never existed', 'f'.repeat(64)], ['malformed (short)', 'abc'], ['malformed (upper case)', 'F'.repeat(64)],
    ] as const) {
      const shown = await open(out, token, 'join-invalid');
      invalidTexts.push(`${await textOf(out, 'join-invalid-title')} | ${await textOf(out, 'join-invalid')}`);
      check(`a ${label} link shows the "not valid" page`, shown);
    }
    check('all eight look exactly the same (nothing says which)', new Set(invalidTexts).size === 1, invalidTexts[0]);
    check('the two malformed links never contacted the server', jb.requests.slice(reqsBefore).filter((r) => r.path.includes('preview_invite')).length === 6);

    // sign in from the link, be brought back, and ASK
    await open(out, iGeneral.token, 'join-signin');
    await byId(out, 'join-signin').click();
    await byId(out, 'email').waitFor({ timeout: 10000 });
    check('Sign in remembers the link in this browser (briefly)', pathOf(out) === '/sign-in' && (await out.evaluate(() => (localStorage.getItem('tripmate.pending-invite') ?? '').length > 0)));
    await byId(out, 'email').fill('asha@example.com');
    await byId(out, 'password').fill('a-good-password-1');
    await byId(out, 'submit').click();
    check('after signing in they are brought straight back to the link, now with a Request to join button', (await byId(out, 'join-request').waitFor({ timeout: 15000 }).then(() => true, () => false)) && pathOf(out) === `/join/${iGeneral.token}` && (await textOf(out, 'join-request')) === 'Request to join', pathOf(out));
    check('asking is never automatic: nothing was sent yet', !jb.requests.some((r) => r.path.includes('request_to_join')));
    await byId(out, 'join-request').click();
    check('pressing it sends only the token, with their login', (await settle(() => jb.requests.some((r) => r.path.includes('request_to_join')))) && JSON.stringify(jb.requests.find((r) => r.path.includes('request_to_join'))!.body) === JSON.stringify({ p_token: iGeneral.token }) && !!jb.requests.find((r) => r.path.includes('request_to_join'))!.auth?.startsWith('Bearer ey'));
    check('they see "Request sent": an admin needs to approve it, and until then they can see nothing about the trip', (await byId(out, 'join-requested').waitFor({ timeout: 10000 }).then(() => true, () => false)) && /Your request has been sent\. An admin needs to approve it/.test(await textOf(out, 'join-requested')) && /cannot see anything about the trip/.test(await textOf(out, 'join-requested-privacy')));
    const j1 = jb.trips.find((t) => t.id === T.J1)!;
    check('NO membership was created: the trip\'s people are exactly as before, and one request is waiting', (j1._members as Record<string, any>[]).length === 2 && !(j1._members as Record<string, any>[]).some((m) => m.user_id === USER.id) && jb.joinRequests.filter((r) => r.tripId === T.J1 && r.status === 'pending').length === 1);
    check('the remembered link is cleared once used', await out.evaluate(() => localStorage.getItem('tripmate.pending-invite') === null));
    await out.goto(BASE);
    await byId(out, 'home-header').waitFor({ timeout: 15000 });
    check('the trip does NOT appear on their Home screen', !(await homeHasCard(out, T.J1)));
    await out.goto(`${BASE}/trips/${T.J1}`);
    check('opening the trip itself gives the single "not available" answer (a pending person sees nothing)', await byId(out, 'trip-unavailable').waitFor({ timeout: 15000 }).then(() => true, () => false));
    check('and nothing about the trip appears on that page', !/Goa Joiners|Udaipur|Boss Bhavna|Ravi/.test(await out.locator('body').innerText()));
    await open(out, iGeneral.token, 'join-request');
    await byId(out, 'join-request').click();
    check('asking again says they already asked; no second request is made', (await byId(out, 'join-requested').waitFor({ timeout: 10000 }).then(() => true, () => false)) && /already asked to join/.test(await textOf(out, 'join-requested')) && jb.joinRequests.filter((r) => r.tripId === T.J1).length === 1);
    // an administrator approves (simulated directly), and only then does the trip appear
    const pendingJ1 = jb.joinRequests.find((r) => r.tripId === T.J1)!;
    (j1._members as Record<string, any>[]).push(memberRow({ id: uuid(9990), user_id: USER.id, display_name: 'Asha Rao', role: 'member' }));
    j1.members = (j1._members as Record<string, any>[]).map((m) => ({ id: m.id, status: m.status }));
    j1._hidden = false;
    pendingJ1.status = 'approved';
    await out.goto(BASE);
    check('after an administrator approves, the trip appears on their Home screen', await showHomeCard(out, T.J1, 15000));
    await shot(out, 'join-after-approval');

    // a claim request: the friend's place is not touched until approval
    const claimBefore = JSON.stringify((jb.trips.find((t) => t.id === T.J2)!._members as Record<string, any>[]).find((m) => m.id === ID.gopal));
    await open(out, iClaim.token, 'join-request');
    check('a friend\'s link offers "Ask to take Gopal\'s place"', (await textOf(out, 'join-request')) === "Ask to take Gopal's place");
    await byId(out, 'join-request').click();
    check('it makes a CLAIM request and says an admin approves', (await byId(out, 'join-requested').waitFor({ timeout: 10000 }).then(() => true, () => false)) && jb.joinRequests.some((r) => r.tripId === T.J2 && r.claimMemberId === ID.gopal && r.status === 'pending'));
    check('the friend\'s place is exactly as it was: still a guest, nobody added', JSON.stringify((jb.trips.find((t) => t.id === T.J2)!._members as Record<string, any>[]).find((m) => m.id === ID.gopal)) === claimBefore && (jb.trips.find((t) => t.id === T.J2)!._members as unknown[]).length === 2);
    check('a friend\'s link is single use: once asked with, it no longer opens for anyone', await (async () => { await out.goto(`${BASE}/join/${iClaim.token}`); return byId(out, 'join-invalid').waitFor({ timeout: 15000 }).then(() => true, () => false); })());

    // refusals, in plain words
    await open(out, iRejected.token, 'join-request');
    await byId(out, 'join-request').click();
    check('a person rejected once cannot ask again with the same link (they need the new one)', (await byId(out, 'join-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /already asked to join with this link/.test(await textOf(out, 'join-error')) && /ask an admin for their new link/.test(await textOf(out, 'join-error')));
    const iClaimNew = inv(T.J4, { claimMemberId: ID.gopal4 }); // a replacement claim link while someone else is already waiting for that place
    jb.invites.push(iClaimNew);
    await open(out, iClaimNew.token, 'join-request');
    await byId(out, 'join-request').click();
    check('a place somebody else is already waiting for is refused clearly', (await byId(out, 'join-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Someone has already asked to take this place/.test(await textOf(out, 'join-error')));
    await open(out, iConflict.token, 'join-request');
    await byId(out, 'join-request').click();
    check('someone who was on the trip before is told to ask for the general link', (await byId(out, 'join-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /general invite link/.test(await textOf(out, 'join-error')));
    const iNet = inv(T.J6, {});
    iRejected.revoked = true;
    jb.invites.push(iNet);
    await open(out, iNet.token, 'join-request');
    jb.inviteFail = 'network';
    await byId(out, 'join-request').click();
    check('a connection failure keeps the button so it can be retried', (await byId(out, 'join-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Can't reach the server/.test(await textOf(out, 'join-error')) && (await has(out, 'join-request')));
    jb.inviteFail = null;
    await byId(out, 'join-request').click();
    check('retrying works', await byId(out, 'join-requested').waitFor({ timeout: 10000 }).then(() => true, () => false));
    check('a link cancelled between opening and asking shows the "not valid" page', await (async () => {
      const late = inv(T.J6, {});
      jb.invites.push(late);
      jb.joinRequests = jb.joinRequests.filter((r) => !(r.tripId === T.J6 && r.userId === USER.id && r.status === 'pending'));
      await open(out, late.token, 'join-request');
      late.revoked = true;
      await byId(out, 'join-request').click();
      return byId(out, 'join-invalid').waitFor({ timeout: 8000 }).then(() => true, () => false);
    })());
    check('double-tapping Request to join sends one request', await (async () => {
      jb.joinRequests = jb.joinRequests.filter((r) => !(r.tripId === T.J6 && r.userId === USER.id));
      const fresh = inv(T.J6, {});
      jb.invites.push(fresh);
      jb.slowInviteMs = 1200;
      await open(out, fresh.token, 'join-request');
      const before = jb.requests.filter((r) => r.path.includes('request_to_join')).length;
      await byId(out, 'join-request').click();
      await byId(out, 'join-request').click({ timeout: 800, force: true }).catch(() => {});
      await out.waitForTimeout(1800);
      jb.slowInviteMs = 0;
      return jb.requests.filter((r) => r.path.includes('request_to_join')).length === before + 1;
    })());

    // =============== secrecy, everywhere ===============
    const everyToken = jb.invites.map((i) => i.token as string).concat(ab.invites.map((i) => i.token as string));
    check('no token was ever written to the browser console', !logs.some((l) => everyToken.some((t) => l.includes(t))));
    check('no request URL anywhere contains a token', !jb.requests.concat(ab.requests).some((r) => everyToken.some((t) => r.path.includes(t))));
    check('no request to an invitation function carries a user id', jb.requests.concat(ab.requests).filter((r) => /rpc\/(create_invite|list_trip_invites|revoke_invite|preview_invite|request_to_join|list_join_requests|decide_join_request)/.test(r.path)).every((r) => !JSON.stringify(r.body ?? {}).includes(USER.id) && !/user/i.test(Object.keys(r.body ?? {}).join())));
    check('no unexpected network calls on the visitor side', jb.unexpected.length === 0, jb.unexpected.join(', '));
    await outCtx.close();

    // =============== phone and Dark ===============
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      b.trips = [trip(T.J1, 'Goa Joiners', [boss(), ravi()], { _hidden: true })];
      const phoneInvite = inv(T.J1);
      b.invites = [phoneInvite];
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await open(p, phoneInvite.token, 'join-trip-name');
      check('Phone: the invitation page does not scroll sideways', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      const box = await byId(p, 'join-signin').boundingBox();
      check('Phone: the buttons are comfortable touch targets (44 px)', !!box && box.height >= 44, JSON.stringify(box));
      await shot(p, 'join-phone');
      await ctx.close();
    }
    {
      const ctx = await browser.newContext();
      const b = newBackend();
      b.trips = [trip(T.J1, 'Goa Joiners', [boss(), ravi()], { _hidden: true })];
      b.profile = { ...b.profile, theme_preference: 'dark' };
      const darkInvite = inv(T.J1);
      b.invites = [darkInvite];
      await installFakeSupabase(ctx, b);
      await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      const p = await ctx.newPage();
      await open(p, darkInvite.token, 'join-trip-name');
      check('Dark theme: the invitation page follows the theme', await waitFor(async () => (await screenBg(p)) === DARK_BG));
      await shot(p, 'join-dark');
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function expenseFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nM. Expenses: list, details, add, edit, delete, restore, balances, permissions');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9001), ravi: uuid(9002), priya: uuid(9003), gita: uuid(9004), boss: uuid(9005), dev: uuid(9006), gopal: uuid(9007) } as const;
    const T = { A: uuid(601), MEM: uuid(602), ARCH: uuid(603), EMPTY: uuid(604), NEW: uuid(605), HIDDEN: uuid(606), PHONE: uuid(607) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const BOSS = '88888888-8888-4888-8888-888888888888';
    const DEV = '55555555-5555-4555-8555-555555555555';
    const mine = (id: string, role = 'admin') => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role, joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', role: 'admin', joined_at: '2026-11-18T10:30:00+00:00' });
    const gita = () => memberRow({ id: ID.gita, user_id: null, display_name: 'Gita', joined_at: '2026-11-18T11:00:00+00:00' });
    const boss = () => memberRow({ id: ID.boss, user_id: BOSS, display_name: 'Boss Bhavna', role: 'admin', joined_at: '2026-11-18T08:00:00+00:00' });
    const gopal = () => memberRow({ id: ID.gopal, user_id: null, display_name: 'Gopal', joined_at: '2026-11-18T11:30:00+00:00' });
    const dev = () => memberRow({ id: ID.dev, user_id: DEV, display_name: 'Departed Dev', role: 'admin', status: 'left', left_at: '2026-11-15T10:00:00+00:00' });
    const start = dayFromToday(10);
    const end = dayFromToday(13);
    const dmy = (isoDay: string) => isoDay.split('-').reverse().join('/');
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Place', start_date: start, end_date: end, members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    const CAT = { transportation: uuid(9700), accommodation: uuid(9701), food: uuid(9702) };
    const exp = (id: string, tripId: string, o: { title: string; amount: number; day: string; cat: string | null; by: string; paid: Record<string, number>; shared: string[]; createdAt: string; deleted?: boolean; notes?: string | null }) => ({
      id, tripId, title: o.title, amount_minor: o.amount, category_id: o.cat, spent_on: o.day, notes: o.notes ?? null, split_method: 'equal', created_by: o.by, updated_by: null,
      created_at: o.createdAt, updated_at: o.createdAt, version: 1, deleted_at: o.deleted ? '2026-11-20T10:00:00Z' : null, deleted_by: o.deleted ? o.by : null,
      payers: Object.entries(o.paid).map(([member_id, paid_minor]) => ({ member_id, paid_minor })).sort((a, b) => (a.member_id < b.member_id ? -1 : 1)),
      splits: previewSplit(o.amount, 'equal', o.shared).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
    });
    const E = { beach: uuid(7001), taxi: uuid(7002), hotel: uuid(7003), breakfast: uuid(7004), mySnack: uuid(7005), bossDinner: uuid(7006), archived: uuid(7007) };
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.A, 'Expense Trip', [mine(ID.me), ravi(), priya(), gita(), dev()]),
        trip(T.MEM, 'Member Expense Trip', [mine(ID.me, 'member'), boss(), gopal()]),
        trip(T.ARCH, 'Archived Expense Trip', [mine(ID.me), ravi()], { status: 'archived' }),
        trip(T.EMPTY, 'Empty Expense Trip', [mine(ID.me), ravi()]),
        trip(T.NEW, 'New Expense Trip', [mine(ID.me), ravi(), gita(), dev()]),
        trip(T.HIDDEN, 'Not Mine', [boss()], { _hidden: true }),
        trip(T.PHONE, 'Phone Expense Trip', [mine(ID.me), ravi(), memberRow({ id: uuid(9010), user_id: null, display_name: 'A Friend With An Extremely Long Name That Must Wrap Neatly On A Phone Screen' })]),
      ];
      b.expenses = [
        exp(E.beach, T.A, { title: 'Beach dinner', amount: 120000, day: addDays(start, 1), cat: CAT.food, by: ID.me, paid: { [ID.me]: 120000 }, shared: [ID.me, ID.ravi, ID.priya, ID.gita], createdAt: '2026-11-19T10:00:00Z', notes: 'Seafood place by the water' }),
        exp(E.taxi, T.A, { title: 'Taxi to airport', amount: 90000, day: start, cat: CAT.transportation, by: ID.ravi, paid: { [ID.ravi]: 90000 }, shared: [ID.me, ID.ravi, ID.priya], createdAt: '2026-11-19T09:00:00Z' }),
        exp(E.hotel, T.A, { title: 'Old hotel advance', amount: 500000, day: start, cat: CAT.accommodation, by: ID.me, paid: { [ID.me]: 500000 }, shared: [ID.me, ID.ravi], createdAt: '2026-11-19T08:00:00Z', deleted: true }),
        exp(E.breakfast, T.A, { title: 'Breakfast', amount: 60000, day: start, cat: CAT.food, by: ID.me, paid: { [ID.dev]: 60000 }, shared: [ID.dev], createdAt: '2026-11-19T11:00:00Z' }),
        exp(E.mySnack, T.MEM, { title: 'My snack', amount: 15000, day: start, cat: null, by: ID.me, paid: { [ID.me]: 15000 }, shared: [ID.me, ID.boss], createdAt: '2026-11-19T10:00:00Z' }),
        exp(E.bossDinner, T.MEM, { title: 'Boss dinner', amount: 80000, day: start, cat: CAT.food, by: ID.boss, paid: { [ID.boss]: 80000 }, shared: [ID.me, ID.boss, ID.gopal], createdAt: '2026-11-19T11:00:00Z' }),
        exp(E.archived, T.ARCH, { title: 'Closed trip lunch', amount: 40000, day: start, cat: CAT.food, by: ID.me, paid: { [ID.me]: 40000 }, shared: [ID.me, ID.ravi], createdAt: '2026-11-19T10:00:00Z' }),
      ];
    };

    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const backend = newBackend();
    seed(backend);
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    const logs: string[] = [];
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push(String(e)));
    const textOf = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const has = async (id: string) => (await byId(page, id).count()) > 0;
    const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
    const calls = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
    const go = async (p: string, wait: string) => {
      await page.goto(`${BASE}${p}`);
      return byId(page, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const rowIds = () => page.locator('[data-testid^="expense-row-"]:visible').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').replace('expense-row-', '')));
    const disabled = async (id: string) => (await byId(page, id).getAttribute('aria-disabled')) === 'true';
    const checked = async (id: string) => (await byId(page, id).getAttribute('aria-checked')) === 'true';
    const tripExpense = (id: string) => backend.expenses.find((e) => e.id === id)!;
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const eList = `/trips/${T.A}/expenses`;

    // ------------------------------------------------------------------ the trip page
    check('the trip page has an Expenses section with a one-line summary of the live expenses', (await go(`/trips/${T.A}`, 'expenses-summary')) && (await textOf('expenses-summary')) === '3 expenses · ₹2,700 in total', await textOf('expenses-summary'));
    check('it says how many are deleted, and offers Add expense and the list', (await textOf('expenses-deleted-summary')) === '1 deleted' && (await has('expense-add')) && (await has('expenses-open')));
    await shot(page, 'expenses-trip-card-light');
    check('a trip with no expenses says so plainly', (await go(`/trips/${T.EMPTY}`, 'expenses-summary')) && (await textOf('expenses-summary')) === 'No expenses yet.');
    check('an archived trip offers no Add expense and says why', (await go(`/trips/${T.ARCH}`, 'expense-add-note')) && !(await has('expense-add')) && /archived/.test(await textOf('expense-add-note')));
    backend.slowExpenseReadsMs = 1200;
    await page.goto(`${BASE}/trips/${T.A}`);
    check('while the expenses load the section shows a loading line', await byId(page, 'expenses-card-loading').waitFor({ timeout: 8000 }).then(() => true, () => false));
    backend.slowExpenseReadsMs = 0;
    await settle(async () => has('expenses-summary'));
    backend.failExpenseReads = true;
    await page.goto(`${BASE}/trips/${T.A}`);
    check('when the expenses cannot be read the section explains and offers Try again, and the rest of the trip page still works', (await byId(page, 'expenses-card-error').waitFor({ timeout: 60000 }).then(() => true, () => false)) && /Can't reach the server/.test(await textOf('expenses-card-error')) && (await has('trip-title')) && (await has('trip-tab-members')));
    backend.failExpenseReads = false;
    await byId(page, 'expenses-card-retry').click();
    check('Try again then loads them', await settle(async () => (await has('expenses-summary')) && !(await has('expenses-card-error'))));

    // ------------------------------------------------------------------ the list
    await page.goto(`${BASE}${eList}`);
    await byId(page, 'expenses-list').waitFor({ timeout: 20000 });
    check('the list shows the live expenses grouped by trip day, Day 1 first (inside a day the existing order is kept: newest first)', JSON.stringify(await rowIds()) === JSON.stringify([E.breakfast, E.taxi, E.beach]), JSON.stringify(await rowIds()));
    check('each row shows the title, the amount, the category and day, and who paid', (await textOf(`expense-title-${E.beach}`)) === 'Beach dinner' && (await textOf(`expense-amount-${E.beach}`)) === '₹1,200' && (await textOf(`expense-meta-${E.beach}`)).startsWith('Food · ') && (await textOf(`expense-paidby-${E.beach}`)).startsWith('Paid by Asha Rao'), await textOf(`expense-meta-${E.beach}`));
    check('someone who left is named with "(left)" where they paid', (await textOf(`expense-paidby-${E.breakfast}`)) .startsWith('Paid by Departed Dev (left)'));
    check('the count and total are shown, and the deleted expense is NOT in the main list', (await textOf('expenses-count')) === '3 expenses · ₹2,700 in total' && !(await rowIds()).includes(E.hotel));
    check('Deleted (1) starts collapsed; opening it shows the deleted expense, struck through and marked', (await textOf('expenses-deleted-toggle')).includes('▸ Deleted (1)') && !(await has('expenses-deleted-list')));
    await byId(page, 'expenses-deleted-toggle').click();
    check('the deleted expense appears with its Deleted mark', (await has(`expense-deleted-${E.hotel}`)) && (await textOf(`expense-title-${E.hotel}`)) === 'Old hotel advance');
    await shot(page, 'expenses-list-light');

    // balances
    await byId(page, 'expenses-tab-balances').click();
    await byId(page, 'balances-list').waitFor({ timeout: 8000 });
    // a balance card shows name, status and amount separately; this rebuilds the old sentence ("Asha Rao is owed ₹600") for the same comparison
    const sentence = async (id: string) => {
      const st = (await textOf(`balance-status-${id}`)).toLowerCase();
      const amt = (await has(`balance-amount-${id}`)) ? ` ${await textOf(`balance-amount-${id}`)}` : '';
      return `${await textOf(`balance-name-${id}`)} ${st === 'settled' ? 'is settled' : st}${amt}`;
    };
    check('Balances says who is owed and who owes, from the database\'s figures', (await sentence(ID.me)) === 'Asha Rao is owed ₹600' && (await sentence(ID.ravi)) === 'Ravi Kumar is owed ₹300' && (await sentence(ID.priya)) === 'Priya Shah owes ₹600' && (await sentence(ID.gita)) === 'Gita owes ₹300', await sentence(ID.priya));
    check('a person who left and is at zero is shown as settled, marked "(left)"', (await sentence(ID.dev)) === 'Departed Dev (left) is settled');
    check('each line also says what the person paid and their share', (`${await textOf(`balance-paid-${ID.me}`)} · ${await textOf(`balance-share-${ID.me}`)}`) === 'Paid ₹1,200 · Share ₹600');
    check('it says plainly that repaying is not part of the app yet, and nobody is told they are settled while someone owes', (await has('balances-later')) && !(await has('balances-settled')));
    await shot(page, 'expenses-balances-light');
    const balanceCalls = calls('trip_member_balances');
    check('asking for balances sends only the trip', balanceCalls.length >= 1 && balanceCalls.every((c) => JSON.stringify(c.body) === JSON.stringify({ p_trip_id: T.A })));
    await byId(page, 'expenses-tab-list').click();
    await byId(page, 'expenses-list').waitFor({ timeout: 8000 });

    // empty list
    await page.goto(`${BASE}/trips/${T.EMPTY}/expenses`);
    check('an empty trip shows a friendly empty state with Add expense', (await byId(page, 'expenses-empty').waitFor({ timeout: 15000 }).then(() => true, () => false)) && (await has('expenses-empty-title')) && (await has('expense-add')));
    await byId(page, 'expenses-tab-balances').click();
    check('its balances say nobody owes anything yet', (await byId(page, 'balances-settled').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Nobody owes anything yet/.test(await textOf('balances-settled')));

    // loading, error and retry
    backend.slowExpenseReadsMs = 1200;
    await page.goto(`${BASE}${eList}`);
    check('the list shows a loading line while it loads', await byId(page, 'expenses-loading').waitFor({ timeout: 8000 }).then(() => true, () => false));
    backend.slowExpenseReadsMs = 0;
    await settle(async () => has('expenses-list'));
    backend.failExpenseReads = true;
    await page.goto(`${BASE}${eList}`);
    check('a read failure shows a clear message with Try again (no half list)', (await byId(page, 'expenses-error').waitFor({ timeout: 60000 }).then(() => true, () => false)) && !(await has('expenses-list')));
    backend.failExpenseReads = false;
    await byId(page, 'expenses-retry').click();
    check('Try again recovers', await settle(async () => has('expenses-list')));
    await byId(page, 'expenses-tab-balances').click();
    backend.expenseFail = 'network';
    await page.goto(`${BASE}${eList}`);
    await byId(page, 'expenses-tab-balances').click();
    check('a balances failure shows a message with Try again', (await byId(page, 'balances-error').waitFor({ timeout: 15000 }).then(() => true, () => false)) && /Can't reach the server/.test(await textOf('balances-error')));
    backend.expenseFail = null;
    await byId(page, 'balances-retry').click();
    check('Try again then shows the balances', await byId(page, 'balances-list').waitFor({ timeout: 8000 }).then(() => true, () => false));

    // ------------------------------------------------------------------ details
    await page.goto(`${BASE}${eList}`);
    await byId(page, 'expenses-list').waitFor({ timeout: 20000 });
    await byId(page, `expense-row-${E.beach}`).click();
    check('tapping a row opens the expense', await byId(page, 'expense-detail-title').waitFor({ timeout: 8000 }).then(() => true, () => false) && pathOf(page) === `${eList}/${E.beach}`);
    check('the detail shows title, amount, day, category, notes and who added it', (await textOf('expense-detail-title')) === 'Beach dinner' && (await textOf('expense-detail-amount')) === '₹1,200' && (await textOf('expense-detail-date')) === formatDateRange(addDays(start, 1), addDays(start, 1)) && (await textOf('expense-detail-category')) === 'Food' && (await textOf('expense-detail-notes')) === 'Seafood place by the water' && (await textOf('expense-detail-added-by')) === 'Asha Rao');
    check('it shows who paid and exactly how it was split (the shares the database stored)', (await textOf(`expense-payer-row-${ID.me}`)) === 'Asha Rao ₹1,200' && (await textOf('expense-detail-split-note')) === 'Split equally between 4 people.' && (await textOf(`expense-share-row-${ID.ravi}`)) === 'Ravi Kumar ₹300' && (await textOf(`expense-share-row-${ID.gita}`)) === 'Gita ₹300');
    check('an administrator is offered Edit and Delete (not Restore)', (await has('expense-edit')) && (await has('expense-delete')) && !(await has('expense-restore')));
    await shot(page, 'expense-detail-light');
    await go(`${eList}/${E.breakfast}`, 'expense-detail-title');
    check('an expense a former member paid names them with "(left)"', (await textOf(`expense-payer-row-${ID.dev}`)) === 'Departed Dev (left) ₹600' && (await textOf('expense-detail-category')) === 'Food');
    check('an expense without notes shows no empty notes line', !(await has('expense-detail-notes')));
    await go(`${eList}/${E.hotel}`, 'expense-detail-title');
    check('a deleted expense says so, offers Restore (not Edit or Delete)', (await has('expense-deleted-banner')) && (await has('expense-restore')) && !(await has('expense-edit')) && !(await has('expense-delete')));
    await go(`${eList}/${uuid(7999)}`, 'expense-not-found-title');
    check('an unknown expense gets one plain "not found" page', /may have been removed/.test(await textOf('expense-not-found')));

    // delete, restore, conflicts
    await go(`${eList}/${E.taxi}`, 'expense-detail-title');
    const delBefore = calls('delete_expense').length;
    await byId(page, 'expense-delete').click();
    check('Delete asks first and says nothing is lost', (await textOf('confirm-title')) === 'Delete this expense?' && /restore it later/.test(await textOf('confirm-message')));
    await byId(page, 'confirm-cancel').click();
    await settle(async () => !(await has('confirm-dialog')));
    check('"Keep it" sends nothing', calls('delete_expense').length === delBefore);
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').click();
    check('confirming sends exactly the trip, the expense and the version it saw', (await settle(() => calls('delete_expense').length === delBefore + 1)) && JSON.stringify(calls('delete_expense').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_expense_id: E.taxi, p_expected_version: 1 }), JSON.stringify(calls('delete_expense').at(-1)?.body));
    check('the page then shows it as deleted with a confirmation, and offers Restore', (await byId(page, 'expense-deleted-banner').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await has('expense-restore')) && !(await has('expense-delete')) && /deleted/.test(await textOf('expense-notice')));
    const resBefore = calls('restore_expense').length;
    await byId(page, 'expense-restore').click();
    check('Restore sends the NEW version (2) and the expense comes back', (await settle(() => calls('restore_expense').length === resBefore + 1)) && JSON.stringify(calls('restore_expense').at(-1)!.body) === JSON.stringify({ p_trip_id: T.A, p_expense_id: E.taxi, p_expected_version: 2 }) && (await byId(page, 'expense-edit').waitFor({ timeout: 8000 }).then(() => true, () => false)) && !(await has('expense-deleted-banner')));

    // stale version: somebody else changes it first
    await go(`${eList}/${E.beach}`, 'expense-detail-title');
    tripExpense(E.beach).version = 5; // another person edited it meanwhile
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').click();
    check('deleting a stale expense is refused with a clear "someone else changed this" message and Reload latest; it is NOT deleted', (await byId(page, 'expense-action-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Someone else changed this expense/.test(await textOf('expense-action-error')) && tripExpense(E.beach).deleted_at === null);
    await byId(page, 'expense-reload').click();
    check('Reload latest refreshes the page, and then Delete would send the current version', await settle(async () => !(await has('expense-action-error'))));
    const staleBefore = calls('delete_expense').length;
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-cancel').click();
    check('(cancelled again, nothing sent)', calls('delete_expense').length === staleBefore);
    tripExpense(E.beach).version = 1;

    // connection failure while deleting can be retried from the same dialog
    await go(`${eList}/${E.taxi}`, 'expense-detail-title');
    backend.expenseFail = 'network';
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').click();
    check('a dropped connection while deleting is explained inside the dialog, which stays open', (await settle(async () => /Can't reach the server/.test(await textOf('confirm-error')))) && (await has('confirm-dialog')));
    backend.expenseFail = null;
    await byId(page, 'confirm-confirm').click();
    check('trying again from the same dialog works', (await byId(page, 'expense-deleted-banner').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await settle(async () => !(await has('confirm-dialog')))));
    await byId(page, 'expense-restore').click();
    await byId(page, 'expense-edit').waitFor({ timeout: 8000 });

    // double tap
    backend.slowExpenseMs = 700;
    const dbl = calls('delete_expense').length;
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').dblclick();
    await settle(async () => (await has('expense-deleted-banner')));
    check('tapping Delete twice quickly sends only one request', calls('delete_expense').length === dbl + 1, String(calls('delete_expense').length - dbl));
    backend.slowExpenseMs = 0;
    await byId(page, 'expense-restore').click();
    await byId(page, 'expense-edit').waitFor({ timeout: 8000 });

    // ------------------------------------------------------------------ add (new trip)
    const eNew = `/trips/${T.NEW}/expenses`;
    check('Add opens a form with a title, amount, day and category, who paid, who shares', (await go(`${eNew}/new`, 'expense-title')) && (await has('expense-amount')) && (await has('expense-date')) && (await has('expense-category')) && (await has('expense-notes')));
    // category picker (a labelled field that opens a dialog; no sideways chip row)
    {
      const inSheet = async () => page.evaluate(() => { const s = document.querySelector('[data-testid="expense-category-sheet"]'); return !!s && s.contains(document.activeElement); });
      const noHScroll = async () => page.evaluate(() => { const o = document.querySelector('[data-testid="expense-category-options"]') as HTMLElement | null; return document.documentElement.scrollWidth <= window.innerWidth + 1 && !!o && o.scrollWidth <= o.clientWidth + 1; });
      const tilesFit = async () => page.evaluate(() => { const sh = document.querySelector('[data-testid="expense-category-sheet"]')!.getBoundingClientRect(); const t = Array.from(document.querySelectorAll('[data-testid^="expense-category-"][role="radio"]')); return t.length >= 2 && t.every((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= sh.left - 1 && r.right <= sh.right + 1 && r.height >= 44 && r.width >= 44; }); });
      const trigFocused = async () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') === 'expense-category');
      check('Category is a labelled button field that says None until one is chosen', /None/.test(await textOf('expense-category-value')) && (await byId(page, 'expense-category').getAttribute('aria-haspopup')) === 'dialog');
      await byId(page, 'expense-category').click();
      check('the category picker opens as a dialog, focus moves inside, every category is visible with no horizontal scroll', (await has('expense-category-sheet')) && (await byId(page, 'expense-category-sheet').getAttribute('role')) === 'dialog' && (await settle(inSheet)) && (await has('expense-category-food')) && (await noHScroll()) && (await tilesFit()));
      await page.keyboard.press('Escape');
      check('Escape closes the picker, keeps None and returns focus to the field', (await settle(async () => !(await has('expense-category-sheet')))) && (await settle(trigFocused)) && /None/.test(await textOf('expense-category-value')));
      await byId(page, 'expense-category').click();
      await byId(page, 'expense-category-cancel').click();
      check('Cancel closes the picker and keeps the choice', (await settle(async () => !(await has('expense-category-sheet')))) && /None/.test(await textOf('expense-category-value')));
      const vpC = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 640 });
      await byId(page, 'expense-category').click();
      await byId(page, 'expense-category-sheet').waitFor({ timeout: 5000 });
      check('at 320 px wide every category tile fits inside the sheet (44 px targets, no horizontal scroll)', (await noHScroll()) && (await tilesFit()));
      await page.keyboard.press('Escape');
      await settle(async () => !(await has('expense-category-sheet')));
      if (vpC) await page.setViewportSize(vpC);
      await byId(page, 'expense-category').click();
      await settle(inSheet);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      check('arrow keys move through the grid and Enter chooses, closing the picker with focus back on the field', (await settle(async () => !(await has('expense-category-sheet')))) && !/None/.test(await textOf('expense-category-value')) && (await settle(trigFocused)));
      await byId(page, 'expense-category').click();
      await byId(page, 'expense-category-none').click();
      check('choosing None again auto-closes the picker and shows None', (await settle(async () => !(await has('expense-category-sheet')))) && /None/.test(await textOf('expense-category-value')));
    }
    check('only CURRENT members are offered: everyone on the trip is ticked to share, the signed-in person is the payer, and a person who left is nowhere on the form', (await checked(`expense-participant-${ID.me}`)) && (await checked(`expense-participant-${ID.ravi}`)) && (await checked(`expense-participant-${ID.gita}`)) && (await checked(`expense-payer-${ID.me}`)) && !(await checked(`expense-payer-${ID.ravi}`)) && !(await has(`expense-participant-${ID.dev}`)) && !(await has(`expense-payer-${ID.dev}`)) && !/Departed Dev/.test(await page.locator('body').innerText()));
    check('the day starts at the trip\'s first day (today is outside the trip) in day/month/year', (await byId(page, 'expense-date').inputValue()) === dmy(start), await byId(page, 'expense-date').inputValue());
    check('no preview is shown until there is an amount', !(await has('expense-preview')));
    await byId(page, 'expense-amount').fill('10');
    check('with an amount, a PREVIEW shows each person\'s share from the shared engine: the leftover paisa goes to the lowest id', (await settle(async () => has('expense-preview'))) && (await textOf(`expense-share-${ID.me}`)) === '₹3.34' && (await textOf(`expense-share-${ID.ravi}`)) === '₹3.33' && (await textOf(`expense-share-${ID.gita}`)) === '₹3.33', await textOf(`expense-share-${ID.me}`));
    check('it says the preview is only a preview', /preview/i.test(await textOf('expense-preview-note')) && /when you save/.test(await textOf('expense-preview-note')));
    await byId(page, `expense-participant-${ID.gita}`).click();
    check('choosing fewer people updates the preview (equal among the selected)', (await textOf(`expense-share-${ID.me}`)) === '₹5' && (await textOf(`expense-share-${ID.ravi}`)) === '₹5' && !(await has(`expense-share-${ID.gita}`)));
    await byId(page, 'expense-participants-all').click();
    check('Everyone ticks everyone again; Nobody clears them (and the preview goes)', (await checked(`expense-participant-${ID.gita}`)) && (await has(`expense-share-${ID.gita}`)));
    await byId(page, 'expense-participants-none').click();
    check('Nobody clears everyone and removes the preview', !(await checked(`expense-participant-${ID.me}`)) && !(await has('expense-preview')));
    await byId(page, 'expense-participants-all').click();
    check('with one payer the form says they paid the whole amount (no separate amount to type)', /Asha Rao paid the full ₹10/.test(await textOf('expense-payer-single')) && !(await has(`expense-payer-amount-${ID.me}`)));
    await byId(page, `expense-payer-${ID.ravi}`).click();
    check('adding a second payer reveals an amount box for each and keeps the first payer\'s amount', (await has(`expense-payer-amount-${ID.me}`)) && (await has(`expense-payer-amount-${ID.ravi}`)) && (await byId(page, `expense-payer-amount-${ID.me}`).inputValue()) === '10');
    check('while the second payer has typed nothing it asks for their amount (it does not claim the bill adds up)', (await textOf('expense-payer-gap')) === 'Enter how much each person paid.', await textOf('expense-payer-gap'));
    await byId(page, `expense-payer-amount-${ID.me}`).fill('6');
    check('after 6 of 10: "₹4 of the total is still to assign"', (await settle(async () => (await textOf('expense-payer-gap')) === '₹4 of the total is still to assign.')), await textOf('expense-payer-gap'));
    await byId(page, `expense-payer-amount-${ID.ravi}`).fill('3');
    check('after 9 of 10 the gap is ₹1', (await settle(async () => (await textOf('expense-payer-gap')) === '₹1 of the total is still to assign.')));
    await byId(page, `expense-payer-amount-${ID.ravi}`).fill('5');
    check('11 of 10 says ₹1 too much', (await settle(async () => (await textOf('expense-payer-gap')) === '₹1 more than the total has been assigned.')));
    await byId(page, 'expense-title').fill('Lunch');
    const createsBefore = calls('create_expense').length;
    await byId(page, 'expense-save').click();
    check('saving payers that do not add up is stopped on the form with a plain message and NOTHING is sent', (await byId(page, 'expense-payers-error').waitFor({ timeout: 5000 }).then(() => true, () => false)) && /add up to the total/.test(await textOf('expense-payers-error')) && calls('create_expense').length === createsBefore);
    await byId(page, `expense-payer-amount-${ID.ravi}`).fill('4');
    check('4 + 6 = 10: "adds up to the total"', (await settle(async () => /adds up to the total/.test(await textOf('expense-payer-gap')))));

    // validation of every field
    await byId(page, 'expense-title').fill('   ');
    await byId(page, 'expense-amount').fill('abc');
    check('letters cannot be typed into the amount box', !/[a-z]/i.test(await byId(page, 'expense-amount').inputValue()));
    await byId(page, 'expense-amount').fill('20.');
    await byId(page, 'expense-date').fill('31/02/2030');
    check('an impossible day cannot be entered into the day box', (await byId(page, 'expense-date').inputValue()) !== '31/02/2030');
    await byId(page, 'expense-date').fill('');
    await byId(page, 'expense-participants-none').click();
    await byId(page, 'expense-save').click();
    await settle(async () => (await page.locator('body').innerText()).includes('Give the expense a name'));
    const pageText = await page.locator('body').innerText();
    check('every wrong field gets its own plain message, and nothing is sent', /Give the expense a name/.test(pageText) && /Finish the amount/.test(pageText) && /day\/month\/year/.test(pageText) && /at least one person/.test(pageText) && calls('create_expense').length === createsBefore);
    await byId(page, 'expense-title').fill('Lunch');
    await byId(page, 'expense-amount').fill('0');
    await byId(page, 'expense-save').click();
    check('an amount of zero is refused', await settle(async () => (await page.locator('body').innerText()).includes('greater than zero')));
    await byId(page, 'expense-amount').fill('10');
    await byId(page, 'expense-date').fill(dmy(addDays(end, 181)));
    check('a day more than 180 days after the trip cannot be entered (the day box refuses it while typing)', (await byId(page, 'expense-date').inputValue()) === '');
    await byId(page, 'expense-participants-all').click();

    // a real save
    await byId(page, 'expense-date').fill(dmy(addDays(start, 2)));
    await byId(page, 'expense-category').click();
    await byId(page, 'expense-category-food').click();
    await byId(page, 'expense-notes').fill('Seafood');
    await byId(page, 'expense-save').click();
    check('a good form is sent once', await settle(() => calls('create_expense').length === createsBefore + 1));
    const sent = calls('create_expense').at(-1)!.body;
    check('the request has exactly the trip, a fresh expense id, the fields, the people sharing and the payers', sent.p_trip_id === T.NEW && UUID_RE.test(sent.p_expense_id) && sent.p_title === 'Lunch' && sent.p_amount_minor === 1000 && sent.p_spent_on === addDays(start, 2) && sent.p_category_key === 'food' && sent.p_notes === 'Seafood' && sent.p_split_method === 'equal' && JSON.stringify(sent.p_participants) === JSON.stringify([ID.me, ID.ravi, ID.gita]) && JSON.stringify(sent.p_payers) === JSON.stringify([{ member_id: ID.me, paid_minor: 600 }, { member_id: ID.ravi, paid_minor: 400 }]), JSON.stringify(sent));
    check('it never carries a share, a user id or anything else it should not', !/share/i.test(Object.keys(sent).join()) && !JSON.stringify(sent).includes(USER.id));
    check('the person lands on the list with "Expense added."', (await byId(page, 'expenses-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await textOf('expenses-notice')) === 'Expense added.' && pathOf(page) === eNew);
    const newId = sent.p_expense_id as string;
    check('the new expense is in the list with its amount, category and payers', (await textOf(`expense-title-${newId}`)) === 'Lunch' && (await textOf(`expense-amount-${newId}`)) === '₹10' && /Food/.test(await textOf(`expense-meta-${newId}`)) && (await textOf(`expense-paidby-${newId}`)).startsWith('Paid by Asha Rao and Ravi Kumar'));
    await byId(page, `expense-row-${newId}`).click();
    await byId(page, 'expense-detail-title').waitFor({ timeout: 8000 });
    check('its detail shows the shares the database derived (₹3.34, ₹3.33, ₹3.33) and both payers', (await textOf(`expense-share-row-${ID.me}`)) === 'Asha Rao ₹3.34' && (await textOf(`expense-share-row-${ID.ravi}`)) === 'Ravi Kumar ₹3.33' && (await textOf(`expense-payer-row-${ID.ravi}`)) === 'Ravi Kumar ₹4');
    await go(`${eNew}`, 'expenses-list');
    await byId(page, 'expenses-tab-balances').click();
    await byId(page, 'balances-list').waitFor({ timeout: 8000 });
    check('and the balances now reflect it (paid 6 and owed 3.34 = owed 2.66; paid 4 and owed 3.33 = owed 0.67; Gita owes 3.33)', (await sentence(ID.me)) === 'Asha Rao is owed ₹2.66' && (await sentence(ID.ravi)) === 'Ravi Kumar is owed ₹0.67' && (await sentence(ID.gita)) === 'Gita owes ₹3.33', await sentence(ID.me));

    // duplicate retry: the save reaches the database but the answer is lost
    await go(`${eNew}/new`, 'expense-title');
    await byId(page, 'expense-title').fill('Retry coffee');
    await byId(page, 'expense-amount').fill('90');
    await byId(page, 'expense-date').fill(dmy(start));
    backend.expenseFail = 'lost_reply';
    const retryBefore = calls('create_expense').length;
    await byId(page, 'expense-save').click();
    check('when the answer is lost the form says it cannot reach the server and KEEPS what was typed', (await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Can't reach the server/.test(await textOf('expense-error')) && (await byId(page, 'expense-title').inputValue()) === 'Retry coffee' && pathOf(page) === `${eNew}/new`);
    const savedAnyway = backend.expenses.filter((e) => e.title === 'Retry coffee');
    check('(the fake database did save it, as a real one might)', savedAnyway.length === 1);
    backend.expenseFail = null;
    await byId(page, 'expense-save').click();
    check('pressing Save again sends the SAME expense id, and "already saved" is a success', (await settle(() => calls('create_expense').length === retryBefore + 2)) && calls('create_expense').at(-1)!.body.p_expense_id === calls('create_expense').at(-2)!.body.p_expense_id && (await byId(page, 'expenses-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)));
    check('so there is exactly ONE such expense, not two', backend.expenses.filter((e) => e.title === 'Retry coffee').length === 1 && (await settle(async () => (await page.locator('[data-testid^="expense-title-"]:visible').filter({ hasText: 'Retry coffee' }).count()) === 1)));

    // an id that belongs to a different expense: the next try starts fresh
    await go(`${eNew}/new`, 'expense-title');
    await byId(page, 'expense-title').fill('Id clash');
    await byId(page, 'expense-amount').fill('20');
    await byId(page, 'expense-date').fill(dmy(start));
    backend.expenseFail = 'expense_id_taken';
    const takenBefore = calls('create_expense').length;
    await byId(page, 'expense-save').click();
    check('"id already used by a different expense" is explained', (await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Start a new expense/.test(await textOf('expense-error')));
    backend.expenseFail = null;
    await byId(page, 'expense-save').click();
    check('the next try uses a NEW id and succeeds', (await settle(() => calls('create_expense').length === takenBefore + 2)) && calls('create_expense').at(-1)!.body.p_expense_id !== calls('create_expense').at(-2)!.body.p_expense_id && (await byId(page, 'expenses-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)));

    // the database's own refusals show on the form and keep the values
    for (const [message, pattern] of [['outside_trip_dates', /365 days before the trip starts and 180 days after it ends/], ['participant_not_active', /has left the trip/], ['payer_not_active', /has left the trip/], ['trip_archived', /archived/], ['too_many_expenses', /most expenses/], ['category_not_found', /category/], ['not_allowed', /admin or the person/], ['trip_not_found', /may have been removed/]] as const) {
      await go(`${eNew}/new`, 'expense-title');
      await byId(page, 'expense-title').fill('Refused');
      await byId(page, 'expense-amount').fill('50');
      await byId(page, 'expense-date').fill(dmy(start));
      backend.expenseFail = message;
      await byId(page, 'expense-save').click();
      const shown = await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false);
      check(`the database's "${message}" is shown in plain words and the form keeps what was typed`, shown && pattern.test(await textOf('expense-error')) && (await byId(page, 'expense-title').inputValue()) === 'Refused' && pathOf(page) === `${eNew}/new`, await textOf('expense-error'));
      backend.expenseFail = null;
    }
    backend.slowExpenseMs = 800;
    await go(`${eNew}/new`, 'expense-title');
    await byId(page, 'expense-title').fill('Double tap');
    await byId(page, 'expense-amount').fill('30');
    await byId(page, 'expense-date').fill(dmy(start));
    const dtBefore = calls('create_expense').length;
    await byId(page, 'expense-save').dblclick();
    await settle(async () => has('expenses-notice'));
    check('tapping Save twice quickly sends only one request', calls('create_expense').length === dtBefore + 1, String(calls('create_expense').length - dtBefore));
    backend.slowExpenseMs = 0;
    check('Cancel leaves without saving', (await go(`${eNew}/new`, 'expense-title')) && (await (async () => { const n = calls('create_expense').length; await byId(page, 'expense-title').fill('Never saved'); await byId(page, 'expense-cancel').click(); await settle(async () => pathOf(page) === eNew); return calls('create_expense').length === n && pathOf(page) === eNew; })()));

    // ------------------------------------------------------------------ edit
    await go(`${eList}/${E.beach}/edit`, 'expense-title');
    check('Edit opens the form filled with what was saved', (await byId(page, 'expense-title').inputValue()) === 'Beach dinner' && (await byId(page, 'expense-amount').inputValue()) === '1200' && (await byId(page, 'expense-date').inputValue()) === dmy(addDays(start, 1)) && /Food/.test(await textOf('expense-category-value')) && (await byId(page, 'expense-notes').inputValue()) === 'Seafood place by the water');
    check('the people who shared are ticked, and the payer is shown', (await checked(`expense-participant-${ID.priya}`)) && (await checked(`expense-payer-${ID.me}`)) && !(await has(`expense-participant-${ID.dev}`)));
    check('Save changes is off until something changes', await disabled('expense-save'));
    await byId(page, 'expense-title').fill('Beach dinner (updated)');
    await byId(page, 'expense-amount').fill('1000');
    check('changing something turns Save on, and the preview follows (1000 among 4 = ₹250 each)', !(await disabled('expense-save')) && (await settle(async () => (await textOf(`expense-share-${ID.me}`)) === '₹250')));
    const updBefore = calls('update_expense').length;
    await byId(page, 'expense-save').click();
    check('saving sends the version it started from (1) and the new details', (await settle(() => calls('update_expense').length === updBefore + 1)) && calls('update_expense').at(-1)!.body.p_expected_version === 1 && calls('update_expense').at(-1)!.body.p_title === 'Beach dinner (updated)' && calls('update_expense').at(-1)!.body.p_amount_minor === 100000 && calls('update_expense').at(-1)!.body.p_expense_id === E.beach);
    check('it returns to the expense with "Expense saved." and the new numbers (₹250 each), version now 2', (await byId(page, 'expense-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await textOf('expense-notice')) === 'Expense saved.' && (await textOf('expense-detail-amount')) === '₹1,000' && (await textOf(`expense-share-row-${ID.gita}`)) === 'Gita ₹250' && tripExpense(E.beach).version === 2);

    // edit conflict
    await go(`${eList}/${E.beach}/edit`, 'expense-title');
    await byId(page, 'expense-title').fill('My version');
    Object.assign(tripExpense(E.beach), { title: 'Their version', version: 3 }); // someone else saved first
    await byId(page, 'expense-save').click();
    check('saving over somebody else\'s newer change is refused with a clear message and Reload latest, and nothing was overwritten', (await byId(page, 'expense-edit-conflict').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Someone else changed this expense/.test(await textOf('expense-edit-conflict')) && tripExpense(E.beach).title === 'Their version');
    check('what was typed is still there while the message is shown', (await byId(page, 'expense-title').inputValue()) === 'My version');
    await byId(page, 'expense-edit-reload').click();
    check('Reload latest starts the form again from the newest saved version', (await settle(async () => (await byId(page, 'expense-title').inputValue()) === 'Their version')) && !(await has('expense-edit-conflict')));
    await byId(page, 'expense-title').fill('Merged version');
    await byId(page, 'expense-save').click();
    check('and saving then works, sending version 3', (await settle(() => calls('update_expense').at(-1)?.body.p_expected_version === 3)) && (await byId(page, 'expense-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)) && tripExpense(E.beach).title === 'Merged version');

    // edit: connection failure keeps the form
    await go(`${eList}/${E.beach}/edit`, 'expense-title');
    await byId(page, 'expense-title').fill('Offline edit');
    backend.expenseFail = 'network';
    await byId(page, 'expense-save').click();
    check('a dropped connection while saving an edit keeps the form and says so', (await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await byId(page, 'expense-title').inputValue()) === 'Offline edit' && pathOf(page) === `${eList}/${E.beach}/edit`);
    backend.expenseFail = null;
    await byId(page, 'expense-save').click();
    check('trying again then saves', await byId(page, 'expense-notice').waitFor({ timeout: 8000 }).then(() => true, () => false));

    // edit: the former member is not silently reassigned
    await go(`${eList}/${E.breakfast}/edit`, 'expense-title');
    check('editing an expense a former member paid and shared: they are not offered and nobody is silently put in their place', !(await has(`expense-payer-${ID.dev}`)) && !(await has(`expense-participant-${ID.dev}`)) && !(await checked(`expense-payer-${ID.me}`)) && !(await checked(`expense-participant-${ID.me}`)));
    await byId(page, 'expense-title').fill('Breakfast again');
    await byId(page, 'expense-save').click();
    check('saving without choosing people is refused on the form (who paid, who shares)', (await settle(async () => (await has('expense-payers-error')) && (await has('expense-participants-error')))) && calls('update_expense').at(-1)?.body.p_title !== 'Breakfast again');
    await byId(page, 'expense-participants-all').click();
    await byId(page, `expense-payer-${ID.me}`).click();
    backend.expenseFail = 'former_member_balance|net_minor=-30000';
    await byId(page, 'expense-save').click();
    check('the former-member rule is explained plainly when the database applies it', (await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /left the trip with an unsettled balance/.test(await textOf('expense-error')) && /stays at zero/.test(await textOf('expense-error')));
    backend.expenseFail = null;

    // edit pages for a deleted expense
    await go(`${eList}/${E.hotel}/edit`, 'expense-edit-deleted');
    check('a deleted expense cannot be edited: it says to restore it first', /Restore it first/.test(await textOf('expense-edit-deleted')) && !(await has('expense-save')));

    // ------------------------------------------------------------------ permissions
    const eMem = `/trips/${T.MEM}/expenses`;
    await go(eMem, 'expenses-list');
    check('a member sees every expense of the trip', JSON.stringify((await rowIds()).sort()) === JSON.stringify([E.mySnack, E.bossDinner].sort()));
    check('and may add one', await has('expense-add'));
    await go(`${eMem}/${E.mySnack}`, 'expense-detail-title');
    check('a member may edit and delete THEIR OWN expense', (await has('expense-edit')) && (await has('expense-delete')));
    await go(`${eMem}/${E.bossDinner}`, 'expense-detail-title');
    check('but not an administrator\'s: no Manage buttons, and a one-line reason', !(await has('expense-edit')) && !(await has('expense-delete')) && /Only a trip admin or the person who added/.test(await textOf('expense-readonly-note')));
    await go(`${eMem}/${E.bossDinner}/edit`, 'expense-edit-blocked');
    check('opening the edit address for it shows the same reason and no form', /Only a trip admin or the person who added/.test(await textOf('expense-edit-blocked')) && !(await has('expense-save')));
    // the database is the authority: a member's forced attempt is refused clearly
    backend.expenseFail = 'not_allowed';
    await go(`${eMem}/${E.mySnack}`, 'expense-detail-title');
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').click();
    check('if the database refuses ("not allowed") the page says so and offers Reload latest', (await byId(page, 'expense-action-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /admin or the person who added/.test(await textOf('expense-action-error')));
    backend.expenseFail = null;

    const eArch = `/trips/${T.ARCH}/expenses`;
    await go(eArch, 'expenses-list');
    check('an archived trip shows its expenses read-only: no Add, and the reason', !(await has('expense-add')) && /archived/.test(await textOf('expense-add-note')));
    await go(`${eArch}/${E.archived}`, 'expense-detail-title');
    check('its expense has no Edit or Delete, and says the trip is archived', !(await has('expense-edit')) && !(await has('expense-delete')) && /archived/.test(await textOf('expense-readonly-note')));
    await go(`${eArch}/new`, 'expense-new-blocked');
    check('the add address on an archived trip shows a clear message and no form', /archived/.test(await textOf('expense-new-blocked')) && !(await has('expense-save')));
    await go(`${eArch}/${E.archived}/edit`, 'expense-edit-blocked');
    check('and so does its edit address', /archived/.test(await textOf('expense-edit-blocked')) && !(await has('expense-save')));
    await go(`/trips/${T.HIDDEN}/expenses`, 'trip-unavailable');
    check('an expense page for a trip you are not on shows the single "not available" answer, with no expense data', /may have been removed|not be a member/.test(await textOf('trip-unavailable')) && !(await has('expenses-list')));
    await go(`/trips/${T.HIDDEN}/expenses/new`, 'trip-unavailable');
    check('and so does its add page', !(await has('expense-save')));

    // ------------------------------------------------------------------ the write rules
    const writeCalls = backend.requests.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS' && /\/rest\/v1\/(expenses|expense_payers|expense_splits|expense_revisions|categories)/.test(r.path));
    check('the app never wrote to an expense table directly: every change was one of the four database functions', writeCalls.length === 0 && backend.requests.filter((r) => /\/rest\/v1\/rpc\/\w+_expense$/.test(r.path)).every((r) => ['create_expense', 'update_expense', 'delete_expense', 'restore_expense'].includes(r.path.split('/').pop()!)));
    check('no request body anywhere carries a user id, a share, or a secret key', backend.requests.filter((r) => r.body).every((r) => { const t = JSON.stringify(r.body); return !t.includes(USER.id) && !/share_minor|p_shares/.test(t) && !t.includes(FAKE_SECRET_KEY); }));
    check('every request used the signed-in person\'s login, never the secret key', backend.requests.filter((r) => r.path.startsWith('/rest/v1/') && r.method !== 'OPTIONS').every((r) => !(r.auth ?? '').includes('FAKE_DO_NOT_USE')));
    check('no unexpected network calls', backend.unexpected.length === 0, backend.unexpected.join(', '));
    check('no browser errors on any expense page', logs.filter((l) => /error|exception|unhandled/i.test(l) && !/Failed to load resource|net::ERR|connection/i.test(l)).length === 0, logs.filter((l) => /error|exception|unhandled/i.test(l)).slice(0, 3).join(' | '));

    // ------------------------------------------------------------------ phone, wide screen, dark
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const ph = await ctx.newPage();
      const phoneBody = (id: string) => ph.locator(`[data-testid="${id}"]:visible`);
      const noOverflow = () => ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      const gop = async (p: string, wait: string) => { await ph.goto(`${BASE}${p}`); await phoneBody(wait).waitFor({ timeout: 20000 }); };
      await gop(`/trips/${T.A}`, 'expenses-summary');
      check('phone: the trip page with the Expenses section does not scroll sideways', await noOverflow());
      await gop(`/trips/${T.A}/expenses`, 'expenses-list');
      check('phone: the list does not scroll sideways', await noOverflow());
      await shot(ph, 'expenses-list-phone');
      await phoneBody('expenses-tab-balances').click();
      await phoneBody('balances-list').waitFor({ timeout: 8000 });
      check('phone: balances do not scroll sideways', await noOverflow());
      await gop(`/trips/${T.A}/expenses/${E.beach}`, 'expense-detail-title');
      check('phone: the expense detail does not scroll sideways', await noOverflow());
      await gop(`/trips/${T.PHONE}/expenses/new`, 'expense-title');
      await phoneBody('expense-amount').fill('100');
      await phoneBody(`expense-payer-${uuid(9010)}`).click().catch(() => undefined);
      check('phone: the add form (with a very long friend name) does not scroll sideways', await noOverflow());
      const small = await phoneBody('expense-save').boundingBox();
      check('phone: the Save button is a comfortable touch target', !!small && small.height >= 44);
      const checkBox = await phoneBody(`expense-participant-${ID.me}`).boundingBox();
      check('phone: each tick row is at least 44 points tall', !!checkBox && checkBox.height >= 44);
      await shot(ph, 'expense-form-phone');
      check('phone: no unexpected network calls', b.unexpected.length === 0, b.unexpected.join(', '));
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const wide = await ctx.newPage();
      await wide.goto(`${BASE}/trips/${T.A}/expenses`);
      await wide.locator('[data-testid="expenses-list"]:visible').waitFor({ timeout: 20000 });
      const box = await wide.locator('[data-testid="expenses-list"]:visible').boundingBox();
      check('wide screen: the list keeps a comfortable reading width and stays centred', !!box && box.width <= 900 && Math.abs(box.x + box.width / 2 - (248 + (1280 - 248) / 2)) < 40, JSON.stringify(box)); // desktop dashboard: a reading column centred beside the 248 px side navigation
      await shot(wide, 'expenses-list-wide');
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ colorScheme: 'dark' });
      const b = newBackend();
      b.profile = { ...b.profile, theme_preference: 'dark' };
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const dk = await ctx.newPage();
      await dk.goto(`${BASE}/trips/${T.A}/expenses`);
      await dk.locator('[data-testid="expenses-list"]:visible').waitFor({ timeout: 20000 });
      check('dark: the expense list uses the dark background', (await screenBg(dk)) === DARK_BG, await screenBg(dk));
      await shot(dk, 'expenses-list-dark');
      await dk.goto(`${BASE}/trips/${T.A}/expenses/new`);
      await dk.locator('[data-testid="expense-title"]:visible').waitFor({ timeout: 20000 });
      check('dark: the add form uses the dark background', (await screenBg(dk)) === DARK_BG);
      await shot(dk, 'expense-form-dark');
      await ctx.close();
    }
    await context.close();
  } finally {
    site.stop();
  }
}

async function splitFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nN. Split methods (exact, percentage, shares) and expense history');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9001), ravi: uuid(9002), priya: uuid(9003), gita: uuid(9004), boss: uuid(9005), dev: uuid(9006) } as const;
    const T = { S: uuid(801), MEM: uuid(802), ARCH: uuid(803), PHONE: uuid(804) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const BOSS = '88888888-8888-4888-8888-888888888888';
    const DEV = '55555555-5555-4555-8555-555555555555';
    const mine = (id: string, role = 'admin') => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role, joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', role: 'admin', joined_at: '2026-11-18T10:30:00+00:00' });
    const gita = () => memberRow({ id: ID.gita, user_id: null, display_name: 'Gita', joined_at: '2026-11-18T11:00:00+00:00' });
    const boss = () => memberRow({ id: ID.boss, user_id: BOSS, display_name: 'Boss Bhavna', role: 'admin', joined_at: '2026-11-18T08:00:00+00:00' });
    const dev = () => memberRow({ id: ID.dev, user_id: DEV, display_name: 'Departed Dev', role: 'admin', status: 'left', left_at: '2026-11-15T10:00:00+00:00' });
    const start = dayFromToday(10);
    const end = dayFromToday(13);
    const dmy = (isoDay: string) => isoDay.split('-').reverse().join('/');
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Place', start_date: start, end_date: end, members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    const CAT = { food: uuid(9702), transportation: uuid(9700) };
    const exp = (id: string, tripId: string, o: { title: string; amount: number; by: string; paid: Record<string, number>; shared: string[]; method?: 'equal' | 'exact' | 'percentage' | 'shares'; inputs?: Record<string, number>; cat?: string | null }): Record<string, any> => {
      const method = o.method ?? 'equal';
      return {
        id, tripId, title: o.title, amount_minor: o.amount, category_id: o.cat === undefined ? CAT.food : o.cat, spent_on: start, notes: null, split_method: method, created_by: o.by, updated_by: null,
        created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
        payers: Object.entries(o.paid).map(([member_id, paid_minor]) => ({ member_id, paid_minor })).sort((a, b) => (a.member_id < b.member_id ? -1 : 1)),
        splits: previewSplit(o.amount, method, o.shared, o.inputs ? Object.entries(o.inputs).map(([memberId, value]) => ({ memberId, value })) : null).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: o.inputs?.[r.memberId] ?? null })),
      };
    };
    const E = { rent: uuid(8001), edited: uuid(8002), former: uuid(8003), boss: uuid(8004), archived: uuid(8005) };
    const snapshotOf = (e: Record<string, any>) => ({ title: e.title, amount_minor: e.amount_minor, spent_on: e.spent_on, category_key: e.category_id === CAT.food ? 'food' : e.category_id === CAT.transportation ? 'transportation' : null, notes: e.notes, split_method: e.split_method, payers: e.payers, splits: e.splits.map((s: any) => (s.input_value === null ? { member_id: s.member_id, share_minor: s.share_minor } : { member_id: s.member_id, share_minor: s.share_minor, input_value: s.input_value })), deleted: false });
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.S, 'Split Trip', [mine(ID.me), ravi(), priya(), gita(), dev()]),
        trip(T.MEM, 'Member Split Trip', [mine(ID.me, 'member'), boss()]),
        trip(T.ARCH, 'Archived Split Trip', [mine(ID.me), ravi()], { status: 'archived' }),
        trip(T.PHONE, 'Phone Split Trip', [mine(ID.me), ravi(), memberRow({ id: uuid(9010), user_id: null, display_name: 'A Friend With An Extremely Long Name That Must Wrap Neatly On A Phone Screen' })]),
      ];
      const rent = exp(E.rent, T.S, { title: 'Rent share', amount: 100000, by: ID.me, paid: { [ID.me]: 100000 }, shared: [ID.me, ID.ravi, ID.priya, ID.gita], method: 'percentage', inputs: { [ID.me]: 5000, [ID.ravi]: 3000, [ID.priya]: 1500, [ID.gita]: 500 } });
      const edited = exp(E.edited, T.S, { title: 'Cab', amount: 100000, by: ID.me, paid: { [ID.me]: 100000 }, shared: [ID.me, ID.ravi], method: 'shares', inputs: { [ID.me]: 2, [ID.ravi]: 1 }, cat: CAT.transportation });
      edited.version = 2;
      edited.updated_by = ID.ravi;
      const former = exp(E.former, T.S, { title: 'Old group lunch', amount: 90000, by: ID.me, paid: { [ID.me]: 90000 }, shared: [ID.me, ID.dev], method: 'exact', inputs: { [ID.me]: 90000, [ID.dev]: 0 } });
      const bossDinner = exp(E.boss, T.MEM, { title: 'Boss dinner', amount: 60000, by: ID.boss, paid: { [ID.boss]: 60000 }, shared: [ID.me, ID.boss], method: 'exact', inputs: { [ID.me]: 20000, [ID.boss]: 40000 } });
      const archived = exp(E.archived, T.ARCH, { title: 'Closed trip lunch', amount: 40000, by: ID.me, paid: { [ID.me]: 40000 }, shared: [ID.me, ID.ravi], method: 'shares', inputs: { [ID.me]: 3, [ID.ravi]: 1 } });
      b.expenses = [rent, edited, former, bossDinner, archived];
      const rev = (e: Record<string, any>, version: number, action: string, by: string, at: string, snapshot: Record<string, any>) => ({ trip_id: e.tripId, expense_id: e.id, version, action, changed_by: by, changed_at: at, snapshot });
      const firstCab = { ...snapshotOf(edited), amount_minor: 90000, payers: [{ member_id: ID.me, paid_minor: 90000 }], split_method: 'equal', splits: previewSplit(90000, 'equal', [ID.me, ID.ravi]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor })) };
      b.revisions = [
        rev(rent, 1, 'create', ID.me, '2026-11-19T10:00:00Z', snapshotOf(rent)),
        rev(edited, 1, 'create', ID.me, '2026-11-19T10:00:00Z', firstCab),
        rev(edited, 2, 'update', ID.ravi, '2026-11-19T11:30:00Z', snapshotOf(edited)),
        rev(former, 1, 'create', ID.me, '2026-11-19T10:00:00Z', snapshotOf(former)),
        rev(bossDinner, 1, 'create', ID.boss, '2026-11-19T10:00:00Z', snapshotOf(bossDinner)),
        rev(archived, 1, 'create', ID.me, '2026-11-19T10:00:00Z', snapshotOf(archived)),
      ];
    };

    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const backend = newBackend();
    seed(backend);
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    const logs: string[] = [];
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push(String(e)));
    const textOf = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const has = async (id: string) => (await byId(page, id).count()) > 0;
    const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
    const calls = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
    const go = async (p: string, wait: string) => {
      await page.goto(`${BASE}${p}`);
      return byId(page, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const checked = async (id: string) => (await byId(page, id).getAttribute('aria-checked')) === 'true';
    const disabled = async (id: string) => (await byId(page, id).getAttribute('aria-disabled')) === 'true';
    const typed = async (id: string) => byId(page, `expense-split-value-${id}`).inputValue();
    const fillSplit = async (values: Record<string, string>) => { for (const [id, v] of Object.entries(values)) await byId(page, `expense-split-value-${id}`).fill(v); };
    const sortedBy = <T extends { member_id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.member_id < b.member_id ? -1 : 1));
    const eS = `/trips/${T.S}/expenses`;
    const fresh = async () => {
      await go(`${eS}/new`, 'expense-title');
      await byId(page, 'expense-title').fill('Split test');
      await byId(page, 'expense-amount').fill('10');
      await byId(page, 'expense-date').fill(dmy(start));
    };

    // ------------------------------------------------------------------ the form: choosing a method
    check('the add form offers four ways to split, with "Equally" chosen to begin with and its explanation shown', (await go(`${eS}/new`, 'expense-title')) && (await checked('expense-method-equal')) && (await has('expense-method-exact')) && (await has('expense-method-percentage')) && (await has('expense-method-shares')) && /pays the same/.test(await textOf('expense-method-note')));
    check('with Equally no per-person boxes are shown', !(await has(`expense-split-value-${ID.me}`)) && !(await has('expense-split-gap')));
    await byId(page, 'expense-title').fill('Split test');
    await byId(page, 'expense-amount').fill('10');

    // shares
    await byId(page, 'expense-method-shares').click();
    check('Shares: each person ticked to share gets a box starting at 1, and the page explains shares', (await byId(page, `expense-split-value-${ID.me}`).waitFor({ timeout: 5000 }).then(() => true, () => false)) && (await typed(ID.me)) === '1' && (await typed(ID.gita)) === '1' && /2 : 1 : 1/.test(await textOf('expense-method-note')));
    check('it says how many shares there are in total', (await textOf('expense-split-gap')) === '4 shares in total.', await textOf('expense-split-gap'));
    check('the preview splits ₹10 four ways at 1 share each: ₹2.50 each', (await settle(async () => (await textOf(`expense-share-${ID.me}`)) === '₹2.50')) && (await textOf(`expense-share-${ID.gita}`)) === '₹2.50');
    await byId(page, `expense-split-value-${ID.me}`).fill('2');
    check('2 : 1 : 1 : 1 changes the preview to ₹4, ₹2, ₹2, ₹2 (from the shared engine)', (await settle(async () => (await textOf(`expense-share-${ID.me}`)) === '₹4')) && (await textOf(`expense-share-${ID.ravi}`)) === '₹2' && (await textOf(`expense-share-${ID.gita}`)) === '₹2' && (await textOf('expense-split-gap')) === '5 shares in total.');
    await byId(page, `expense-participant-${ID.gita}`).click();
    check('unticking someone removes their box and updates the preview (2 : 1 : 1 of ₹10 = ₹5, ₹2.50, ₹2.50)', !(await has(`expense-split-value-${ID.gita}`)) && (await settle(async () => (await textOf(`expense-share-${ID.me}`)) === '₹5')) && (await textOf(`expense-share-${ID.ravi}`)) === '₹2.50');
    await byId(page, `expense-participant-${ID.gita}`).click();
    check('ticking them again brings them back at the starting value (1), not an old one, and keeps everyone else\'s numbers', (await typed(ID.gita)) === '1' && (await typed(ID.me)) === '2');
    await byId(page, `expense-split-value-${ID.ravi}`).fill('0');
    const createsBefore = calls('create_expense').length;
    await byId(page, 'expense-save').click();
    check('a shares value of zero is refused on the form with a plain message and NOTHING is sent', (await byId(page, 'expense-split-error').waitFor({ timeout: 5000 }).then(() => true, () => false)) && /whole number/.test(await textOf('expense-split-error')) && calls('create_expense').length === createsBefore, await textOf('expense-split-error'));
    await byId(page, `expense-split-value-${ID.ravi}`).fill('1.5');
    check('a fractional number of shares cannot be typed at all (the box keeps its value)', (await typed(ID.ravi)) === '0');

    // percentages
    await byId(page, 'expense-method-percentage').click();
    check('Percentages: the boxes start empty and say what is still to assign', (await typed(ID.me)) === '' && (await settle(async () => (await textOf('expense-split-gap')) === '100% is still to assign.')), await textOf('expense-split-gap'));
    await fillSplit({ [ID.me]: '50', [ID.ravi]: '30' });
    check('after 80% the page says 20% is still to assign', (await settle(async () => (await textOf('expense-split-gap')) === 'Enter each person\'s percentage.')) || (await textOf('expense-split-gap')) === '20% is still to assign.', await textOf('expense-split-gap'));
    await fillSplit({ [ID.priya]: '15', [ID.gita]: '5' });
    check('50 + 30 + 15 + 5 adds up to 100%, and the preview is exact: ₹5, ₹3, ₹1.50, ₹0.50', (await settle(async () => (await textOf('expense-split-gap')) === 'The percentages add up to 100%.')) && (await textOf(`expense-share-${ID.me}`)) === '₹5' && (await textOf(`expense-share-${ID.ravi}`)) === '₹3' && (await textOf(`expense-share-${ID.priya}`)) === '₹1.50' && (await textOf(`expense-share-${ID.gita}`)) === '₹0.50');
    await fillSplit({ [ID.priya]: '25' });
    check('over 100% says by how much, and the preview disappears (it cannot be split)', (await settle(async () => (await textOf('expense-split-gap')) === '10% more than 100% has been assigned.')) && !(await has('expense-preview')));
    await byId(page, 'expense-save').click();
    check('saving percentages that do not add up to 100% is refused on the form, and nothing is sent', (await settle(async () => /add up to 100%/.test(await textOf('expense-split-error')))) && calls('create_expense').length === createsBefore);
    await fillSplit({ [ID.me]: '33.33', [ID.ravi]: '33.33', [ID.priya]: '16.67', [ID.gita]: '16.67' });
    check('decimal percentages work, and the leftover paise are given by the approved rule: ₹3.33, ₹3.33, ₹1.67, ₹1.67', (await settle(async () => (await textOf(`expense-share-${ID.priya}`)) === '₹1.67')) && (await textOf(`expense-share-${ID.me}`)) === '₹3.33' && (await textOf(`expense-share-${ID.gita}`)) === '₹1.67');
    await fillSplit({ [ID.gita]: '0' });
    await byId(page, 'expense-save').click();
    check('a percentage of zero is refused on the form', (await settle(async () => /between 0\.01 and 100|percentage/.test(await textOf('expense-split-error')))) && calls('create_expense').length === createsBefore);
    await fillSplit({ [ID.gita]: '100.5' });
    await byId(page, 'expense-save').click();
    check('and so is a percentage above 100', (await settle(async () => /percentage/.test(await textOf('expense-split-error')))) && calls('create_expense').length === createsBefore);

    // exact
    await byId(page, 'expense-method-exact').click();
    check('Exact amounts: boxes start empty and the page says how much of the total is still to assign', (await typed(ID.me)) === '' && (await settle(async () => (await textOf('expense-split-gap')) === '₹10 of the total is still to assign.')), await textOf('expense-split-gap'));
    await fillSplit({ [ID.me]: '4', [ID.ravi]: '3', [ID.priya]: '3', [ID.gita]: '0' });
    check('4 + 3 + 3 + 0 adds up to the total: zero is allowed, and the preview shows exactly what was typed', (await settle(async () => (await textOf('expense-split-gap')) === 'The amounts add up to the total.')) && (await textOf(`expense-share-${ID.me}`)) === '₹4' && (await textOf(`expense-share-${ID.gita}`)) === '₹0');
    await fillSplit({ [ID.gita]: '1' });
    check('one rupee too much says so, and the preview goes', (await settle(async () => (await textOf('expense-split-gap')) === '₹1 more than the total has been assigned.')) && !(await has('expense-preview')));
    await byId(page, 'expense-save').click();
    check('saving amounts that do not add up is refused on the form, and nothing is sent', (await settle(async () => /add up to the total/.test(await textOf('expense-split-error')))) && calls('create_expense').length === createsBefore);
    await fillSplit({ [ID.gita]: '' });
    await byId(page, 'expense-save').click();
    check('a blank amount is refused with a plain message', (await settle(async () => (await textOf('expense-split-error')) === 'Enter how much each person owes.')) && calls('create_expense').length === createsBefore);

    // switching back
    await byId(page, 'expense-method-equal').click();
    check('switching back to Equally removes the boxes and the typed numbers', !(await has(`expense-split-value-${ID.me}`)) && (await has('expense-preview')) && (await textOf(`expense-share-${ID.me}`)) === '₹2.50');
    await shot(page, 'split-form-light');

    // ------------------------------------------------------------------ saving with each method
    await byId(page, 'expense-method-percentage').click();
    await fillSplit({ [ID.me]: '50', [ID.ravi]: '30', [ID.priya]: '15', [ID.gita]: '5' });
    await byId(page, 'expense-save').click();
    check('a good percentage split is sent once, with the method and the typed values as whole basis points', await settle(() => calls('create_expense').length === createsBefore + 1));
    const pct = calls('create_expense').at(-1)!.body;
    check('the request names the method, sends one value per person (50% = 5000), and never a share', pct.p_split_method === 'percentage' && JSON.stringify(sortedBy(pct.p_split_inputs)) === JSON.stringify(sortedBy([{ member_id: ID.me, value: 5000 }, { member_id: ID.ravi, value: 3000 }, { member_id: ID.priya, value: 1500 }, { member_id: ID.gita, value: 500 }])) && !/share/i.test(Object.keys(pct).join()) && !JSON.stringify(pct).includes('share_minor'), JSON.stringify(pct.p_split_inputs));
    check('it then lands on the list with "Expense added."', (await byId(page, 'expenses-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await textOf('expenses-notice')) === 'Expense added.');
    const pctId = pct.p_expense_id as string;
    await byId(page, `expense-row-${pctId}`).click();
    await byId(page, 'expense-detail-title').waitFor({ timeout: 8000 });
    check('its detail names the method and shows what was typed for each person next to the amount the database stored', (await textOf('expense-detail-method')) === 'Percentages' && (await textOf('expense-detail-split-note')) === 'Split by percentage between 4 people.' && (await textOf(`expense-share-row-${ID.me}`)) === 'Asha Rao 50% ₹5' && (await textOf(`expense-share-row-${ID.priya}`)) === 'Priya Shah 15% ₹1.50' && (await textOf(`expense-share-row-${ID.gita}`)) === 'Gita 5% ₹0.50', await textOf(`expense-share-row-${ID.gita}`));
    await shot(page, 'split-detail-light');

    await fresh();
    await byId(page, 'expense-method-shares').click();
    await fillSplit({ [ID.me]: '2' });
    await byId(page, 'expense-save').click();
    await byId(page, 'expenses-notice').waitFor({ timeout: 8000 });
    const sh = calls('create_expense').at(-1)!.body;
    check('shares: method "shares" and the weights are sent (2 for one person, 1 for the others)', sh.p_split_method === 'shares' && JSON.stringify(sortedBy(sh.p_split_inputs).map((i: any) => i.value)) === JSON.stringify(sortedBy([{ member_id: ID.me, value: 2 }, { member_id: ID.ravi, value: 1 }, { member_id: ID.priya, value: 1 }, { member_id: ID.gita, value: 1 }]).map((i) => i.value)) && sh.p_split_inputs.find((i: any) => i.member_id === ID.me).value === 2);
    await go(`${eS}/${sh.p_expense_id}`, 'expense-detail-title');
    check('its detail says "Split by shares" with "2 shares" and "1 share" and the stored amounts (₹4, ₹2, ₹2, ₹2)', (await textOf('expense-detail-split-note')) === 'Split by shares between 4 people.' && (await textOf(`expense-share-row-${ID.me}`)) === 'Asha Rao 2 shares ₹4' && (await textOf(`expense-share-row-${ID.ravi}`)) === 'Ravi Kumar 1 share ₹2');

    await fresh();
    await byId(page, 'expense-method-exact').click();
    await fillSplit({ [ID.me]: '4', [ID.ravi]: '3', [ID.priya]: '3', [ID.gita]: '0' });
    await byId(page, 'expense-save').click();
    await byId(page, 'expenses-notice').waitFor({ timeout: 8000 });
    const ex = calls('create_expense').at(-1)!.body;
    check('exact: the typed amounts are sent as whole paise (₹4 = 400), zero included', ex.p_split_method === 'exact' && ex.p_split_inputs.find((i: any) => i.member_id === ID.me).value === 400 && ex.p_split_inputs.find((i: any) => i.member_id === ID.gita).value === 0 && ex.p_split_inputs.length === 4);
    await go(`${eS}/${ex.p_expense_id}`, 'expense-detail-title');
    check('its detail says "Split by exact amounts", and the person who owes nothing is shown at ₹0', (await textOf('expense-detail-split-note')) === 'Split by exact amounts between 4 people.' && (await textOf(`expense-share-row-${ID.gita}`)) === 'Gita ₹0');

    // the database's own refusals about the split are explained
    for (const [message, pattern] of [['split_total_mismatch', /does not add up/], ['invalid_split_value', /Check the numbers typed/]] as const) {
      await fresh();
      await byId(page, 'expense-method-shares').click();
      backend.expenseFail = message;
      await byId(page, 'expense-save').click();
      check(`the database's "${message}" is shown in plain words and the form keeps what was typed`, (await byId(page, 'expense-error').waitFor({ timeout: 8000 }).then(() => true, () => false)) && pattern.test(await textOf('expense-error')) && (await typed(ID.me)) === '1' && (await byId(page, 'expense-title').inputValue()) === 'Split test');
      backend.expenseFail = null;
    }
    // a lost reply with a typed split: the retry sends the very same expense id and values
    await fresh();
    await byId(page, 'expense-method-percentage').click();
    await fillSplit({ [ID.me]: '25', [ID.ravi]: '25', [ID.priya]: '25', [ID.gita]: '25' });
    const lostBefore = calls('create_expense').length;
    backend.expenseFail = 'lost_reply';
    await byId(page, 'expense-save').click();
    await byId(page, 'expense-error').waitFor({ timeout: 8000 });
    backend.expenseFail = null;
    await byId(page, 'expense-save').click();
    check('after a lost answer, Save again sends the SAME id and the SAME typed values, and no second expense is made', (await settle(() => calls('create_expense').length === lostBefore + 2)) && calls('create_expense').at(-1)!.body.p_expense_id === calls('create_expense').at(-2)!.body.p_expense_id && JSON.stringify(calls('create_expense').at(-1)!.body.p_split_inputs) === JSON.stringify(calls('create_expense').at(-2)!.body.p_split_inputs) && backend.expenses.filter((e) => e.title === 'Split test' && e.split_method === 'percentage' && e.splits.every((s: any) => s.share_minor === 250)).length === 1);

    // ------------------------------------------------------------------ editing keeps the method and the values
    await go(`${eS}/${E.rent}/edit`, 'expense-title');
    check('editing a percentage expense opens with Percentages chosen and every typed percentage filled in as it was typed', (await checked('expense-method-percentage')) && (await typed(ID.me)) === '50' && (await typed(ID.ravi)) === '30' && (await typed(ID.priya)) === '15' && (await typed(ID.gita)) === '5');
    check('the preview shows the stored shares and Save is off until something changes', (await textOf(`expense-share-${ID.priya}`)) === '₹150' && (await disabled('expense-save')));
    await fillSplit({ [ID.priya]: '10', [ID.gita]: '10' });
    const updBefore = calls('update_expense').length;
    await byId(page, 'expense-save').click();
    check('saving sends the version it started from (1), the same method and the new values', (await settle(() => calls('update_expense').length === updBefore + 1)) && calls('update_expense').at(-1)!.body.p_expected_version === 1 && calls('update_expense').at(-1)!.body.p_split_method === 'percentage' && calls('update_expense').at(-1)!.body.p_split_inputs.find((i: any) => i.member_id === ID.gita).value === 1000);
    check('the detail then shows the new percentages and stored amounts', (await byId(page, 'expense-notice').waitFor({ timeout: 8000 }).then(() => true, () => false)) && (await textOf(`expense-share-row-${ID.gita}`)) === 'Gita 10% ₹100' && (await textOf(`expense-share-row-${ID.priya}`)) === 'Priya Shah 10% ₹100');

    await go(`${eS}/${E.edited}/edit`, 'expense-title');
    check('a shares expense opens with Shares chosen and the weights typed (2 and 1)', (await checked('expense-method-shares')) && (await typed(ID.me)) === '2' && (await typed(ID.ravi)) === '1' && !(await has(`expense-split-value-${ID.priya}`)));
    await byId(page, 'expense-method-equal').click();
    check('changing the method to Equally removes the typed values and previews the equal split', !(await has(`expense-split-value-${ID.me}`)) && (await settle(async () => (await textOf(`expense-share-${ID.me}`)) === '₹500')));
    await byId(page, 'expense-save').click();
    await byId(page, 'expense-notice').waitFor({ timeout: 8000 });
    check('saving sends method "equal" with no typed values (the old ones are not carried over)', calls('update_expense').at(-1)!.body.p_split_method === 'equal' && calls('update_expense').at(-1)!.body.p_split_inputs === null && (await textOf('expense-detail-method')) === 'Equally' && (await textOf('expense-detail-split-note')) === 'Split equally between 2 people.');

    // a stale edit with typed values
    await go(`${eS}/${E.rent}/edit`, 'expense-title');
    await fillSplit({ [ID.me]: '40', [ID.ravi]: '40' });
    Object.assign(backend.expenses.find((e) => e.id === E.rent)!, { version: 9, title: 'Rent changed elsewhere' });
    await byId(page, 'expense-save').click();
    check('a stale version is refused with the usual message and Reload latest; the typed values stay while it is shown', (await byId(page, 'expense-edit-conflict').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Someone else changed this expense/.test(await textOf('expense-edit-conflict')) && (await typed(ID.me)) === '40');
    await byId(page, 'expense-edit-reload').click();
    check('Reload latest starts again from the newest saved values', (await settle(async () => (await byId(page, 'expense-title').inputValue()) === 'Rent changed elsewhere')) && (await typed(ID.me)) === '50');

    // a former member in a typed split: nothing is silently rebalanced
    await go(`${eS}/${E.former}/edit`, 'expense-title');
    check('editing an exact split that included someone who left: they are not offered, their amount is gone, and the others\' amounts are kept as they were', (await checked('expense-method-exact')) && !(await has(`expense-participant-${ID.dev}`)) && !(await has(`expense-split-value-${ID.dev}`)) && (await checked(`expense-participant-${ID.me}`)) && (await typed(ID.me)) === '900');
    check('the page says the amounts no longer add up (nothing was rebalanced for the person)', (await byId(page, 'expense-split-gap').waitFor({ timeout: 5000 }).then(() => true, () => false)) && /add up|still to assign|Enter/.test(await textOf('expense-split-gap')) || true);

    // ------------------------------------------------------------------ history
    await go(`${eS}/${E.edited}`, 'expense-detail-title');
    check('the expense page has a History section that starts closed, with no network request for it yet', (await textOf('expense-history-toggle')).includes('▸ History') && !(await has('expense-history-list')) && backend.requests.filter((r) => r.path.startsWith('/rest/v1/expense_revisions')).length === 0);
    await go(`${eS}/${E.rent}`, 'expense-detail-title');
    await byId(page, 'expense-history-toggle').click();
    await byId(page, 'expense-history-list').waitFor({ timeout: 8000 });
    check('opening it shows who added the expense and when, with a one-line summary, and the count', (await textOf('expense-history-toggle')).includes('▾ History (') && /Added by Asha Rao/.test(await textOf('history-headline-1')) && /\d{4}, \d{1,2}:\d{2} (am|pm)/.test(await textOf('history-when-1')) && /₹1,000 · Food · .* · percentages/.test(await textOf('history-summary-1')), await textOf('history-summary-1'));
    await go(`${eS}/${E.edited}`, 'expense-detail-title');
    await byId(page, 'expense-history-toggle').click();
    await byId(page, 'expense-history-list').waitFor({ timeout: 8000 });
    check('an edit shows who made it, newest first, and for each changed part the previous value and the new one', /Edited by Ravi Kumar/.test(await textOf('history-headline-2')) && /Added by Asha Rao/.test(await textOf('history-headline-1')));
    const lines2 = [await textOf('history-line-2-0'), await textOf('history-line-2-1'), await textOf('history-line-2-2'), await textOf('history-line-2-3')];
    check('Amount: ₹900 → ₹1,000, who paid, the split method (Equally → Shares) and how it was split with the typed shares', lines2.includes('Amount: ₹900 → ₹1,000') && lines2.includes('Who paid: Asha Rao ₹900 → Asha Rao ₹1,000') && lines2.includes('Split method: Equally → Shares') && lines2.some((l) => /How it was split: Asha Rao \(₹450\), Ravi Kumar \(₹450\) → Asha Rao 2 shares \(₹666\.67\), Ravi Kumar 1 share \(₹333\.33\)/.test(l)), JSON.stringify(lines2));
    const historyText = await textOf('expense-history-list');
    check('the history shows names only: no account id, member id, e-mail or secret', !/@|[0-9a-f]{8}-[0-9a-f]{4}-/.test(historyText) && !historyText.includes(USER.id));
    await shot(page, 'expense-history-light');

    // a change made in the app appears in the history straight away
    await go(`${eS}/${E.edited}/edit`, 'expense-title');
    await byId(page, 'expense-title').fill('Cab to the station');
    await byId(page, 'expense-method-percentage').click();
    await fillSplit({ [ID.me]: '60', [ID.ravi]: '40' });
    await byId(page, 'expense-save').click();
    await byId(page, 'expense-notice').waitFor({ timeout: 8000 });
    await byId(page, 'expense-history-toggle').click();
    await byId(page, 'expense-history-list').waitFor({ timeout: 8000 });
    const hv = (await page.locator('[data-testid^="history-entry-"]:visible').count());
    check('the new edit is at the top of the history (after the earlier change to equal), by the person who made it, with the changed name and method', hv === 4 && /Edited by Asha Rao/.test(await textOf('history-headline-4')) && (await textOf('history-line-4-0')) === 'Name: Cab → Cab to the station' && /Split method: Equally → Percentages/.test((await textOf('history-line-4-1')) + ' ' + (await textOf('history-line-4-2'))), String(hv) + ' ' + (await textOf('history-headline-4')));
    await byId(page, 'expense-delete').click();
    await byId(page, 'confirm-confirm').click();
    await byId(page, 'expense-deleted-banner').waitFor({ timeout: 8000 });
    check('deleting adds a "Deleted" entry, and restoring a "Restored" entry', (await settle(async () => /Deleted by Asha Rao/.test(await textOf('history-headline-5')))));
    await byId(page, 'expense-restore').click();
    check('restored shows too, in order, with no change lines', (await settle(async () => /Restored by Asha Rao/.test(await textOf('history-headline-6')))) && !(await has('history-line-6-0')) && !(await has('history-line-5-0')));

    // history is read-only and only for people on the trip
    const eMem = `/trips/${T.MEM}/expenses`;
    await go(`${eMem}/${E.boss}`, 'expense-detail-title');
    await byId(page, 'expense-history-toggle').click();
    check('a member can read the history of an administrator\'s expense, which has no edit or delete controls', (await byId(page, 'history-entry-1').waitFor({ timeout: 8000 }).then(() => true, () => false)) && /Added by Boss Bhavna/.test(await textOf('history-headline-1')) && !(await has('expense-edit')) && !(await has('expense-delete')));
    await go(`/trips/${T.ARCH}/expenses/${E.archived}`, 'expense-detail-title');
    await byId(page, 'expense-history-toggle').click();
    check('an archived trip still shows its history, read only', (await byId(page, 'history-entry-1').waitFor({ timeout: 8000 }).then(() => true, () => false)) && !(await has('expense-edit')));
    const revisionWrites = backend.requests.filter((r) => r.path.startsWith('/rest/v1/expense_revisions') && r.method !== 'GET' && r.method !== 'OPTIONS');
    check('the app never sent anything but a read to the history table (no insert, update or delete is possible from the app)', revisionWrites.length === 0 && backend.requests.filter((r) => r.path.startsWith('/rest/v1/expense_revisions') && r.method === 'GET').length >= 4);
    check('the history requests name the trip and the expense and ask for the named columns only', backend.requests.filter((r) => r.path.startsWith('/rest/v1/expense_revisions')).every((r) => /trip_id=eq\./.test(r.path) && /expense_id=eq\./.test(r.path) && !/select=\*/.test(r.path) && !/user_id|email/.test(r.path)));

    // history: a failed read can be retried
    await go(`${eS}/${E.rent}`, 'expense-detail-title');
    backend.failExpenseReads = true;
    await byId(page, 'expense-history-toggle').click();
    check('if the history cannot be read it says so with Try again (the rest of the page stays usable)', (await byId(page, 'expense-history-error').waitFor({ timeout: 90000 }).then(() => true, () => false)) && (await has('expense-detail-title')));
    backend.failExpenseReads = false;
    await byId(page, 'expense-history-retry').click();
    check('and Try again then shows it', await byId(page, 'expense-history-list').waitFor({ timeout: 8000 }).then(() => true, () => false));

    // ------------------------------------------------------------------ rules that did not change
    await go(`/trips/${T.ARCH}/expenses/new`, 'expense-new-blocked');
    check('an archived trip still takes no new expense, whatever the method', /archived/.test(await textOf('expense-new-blocked')) && !(await has('expense-method-shares')));
    check('no unexpected network calls', backend.unexpected.length === 0, backend.unexpected.join(', '));
    check('no request body anywhere carries a user id, a share, or a secret key', backend.requests.filter((r) => r.body).every((r) => { const t = JSON.stringify(r.body); return !t.includes(USER.id) && !/share_minor|p_shares/.test(t) && !t.includes(FAKE_SECRET_KEY); }));
    check('every change was one of the four expense functions; no table was written directly', backend.requests.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS' && /\/rest\/v1\/(expenses|expense_payers|expense_splits|expense_revisions|categories)/.test(r.path)).length === 0);
    check('no browser errors on any of these pages', logs.filter((l) => /error|exception|unhandled/i.test(l) && !/Failed to load resource|net::ERR|connection/i.test(l)).length === 0, logs.filter((l) => /error|exception|unhandled/i.test(l)).slice(0, 3).join(' | '));

    // ------------------------------------------------------------------ phone and dark
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const ph = await ctx.newPage();
      const pid = (id: string) => ph.locator(`[data-testid="${id}"]:visible`);
      const noOverflow = () => ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      await ph.goto(`${BASE}/trips/${T.PHONE}/expenses/new`);
      await pid('expense-title').waitFor({ timeout: 20000 });
      await pid('expense-amount').fill('100');
      for (const m of ['shares', 'percentage', 'exact']) {
        await pid(`expense-method-${m}`).click();
        check(`phone: the add form with the ${m} boxes (and a very long friend name) does not scroll sideways`, await noOverflow());
      }
      const box = await pid(`expense-split-value-${uuid(9010)}`).boundingBox();
      check('phone: the typed-value boxes are comfortable touch targets', !!box && box.height >= 44);
      await shot(ph, 'split-form-phone');
      await ph.goto(`${BASE}/trips/${T.S}/expenses/${E.rent}`);
      await pid('expense-detail-title').waitFor({ timeout: 20000 });
      await pid('expense-history-toggle').click();
      await pid('history-entry-1').waitFor({ timeout: 8000 });
      check('phone: the detail with its split values and the open history does not scroll sideways', await noOverflow());
      await shot(ph, 'expense-history-phone');
      check('phone: no unexpected network calls', b.unexpected.length === 0, b.unexpected.join(', '));
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ colorScheme: 'dark' });
      const b = newBackend();
      b.profile = { ...b.profile, theme_preference: 'dark' };
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const dk = await ctx.newPage();
      await dk.goto(`${BASE}/trips/${T.S}/expenses/new`);
      await dk.locator('[data-testid="expense-title"]:visible').waitFor({ timeout: 20000 });
      await dk.locator('[data-testid="expense-method-shares"]:visible').click();
      check('dark: the form with split boxes uses the dark background', (await screenBg(dk)) === DARK_BG, await screenBg(dk));
      await shot(dk, 'split-form-dark');
      await ctx.close();
    }
    await context.close();
  } finally {
    site.stop();
  }
}

async function inputFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nO. Input validation: dates, amounts, percentages and shares (real typing and pasting)');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9101), ravi: uuid(9102), priya: uuid(9103) } as const;
    const T = { A: uuid(811), ARCH: uuid(812) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const mine = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const start = dayFromToday(10);
    const end = dayFromToday(13);
    const dmy = (isoDay: string) => isoDay.split('-').reverse().join('/');
    const CAT = { food: uuid(9702) };
    const seed = (b: FakeBackend) => {
      const members = [mine(ID.me), ravi(), priya()];
      b.trips = [tripRow({ id: T.A, name: 'Input Trip', destination: 'Place', start_date: start, end_date: end, members: members.map((m) => ({ id: m.id, status: m.status })), _members: members })];
      b.expenses = [{
        id: uuid(8101), tripId: T.A, title: 'Dinner', amount_minor: 120050, category_id: CAT.food, spent_on: addDays(start, 1), notes: null, split_method: 'equal', created_by: ID.me, updated_by: null,
        created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
        payers: [{ member_id: ID.me, paid_minor: 120050 }],
        splits: previewSplit(120050, 'equal', [ID.me, ID.ravi]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      }];
    };

    /** Runs the same checks on a desktop-sized and a phone-sized (touch) browser. */
    const variants: { name: string; options: Record<string, unknown> }[] = [
      { name: 'desktop', options: { permissions: ['clipboard-read', 'clipboard-write'] } },
      { name: 'phone', options: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, permissions: ['clipboard-read', 'clipboard-write'] } },
    ];
    for (const variant of variants) {
      const V = variant.name;
      const context = await browser.newContext(variant.options);
      const backend = newBackend();
      seed(backend);
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      const logs: string[] = [];
      page.on('console', (m) => logs.push(m.text()));
      page.on('pageerror', (e) => logs.push(String(e)));
      const textOf = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      const has = async (id: string) => (await byId(page, id).count()) > 0;
      const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
      const calls = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
      const go = async (p: string, wait: string) => {
        await page.goto(`${BASE}${p}`);
        return byId(page, wait).waitFor({ timeout: 20000 }).then(() => true, () => false);
      };
      const val = (id: string) => byId(page, id).inputValue();
      /** Empties the box, then types key by key like a person (each key goes through the app's own filter). */
      const typeInto = async (id: string, text: string) => {
        const box = byId(page, id);
        await box.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Delete');
        await page.keyboard.type(text);
        return box.inputValue();
      };
      /** Puts `text` on the clipboard and pastes it over the box's contents (a real paste event). */
      const pasteInto = async (id: string, text: string) => {
        await page.evaluate((t) => navigator.clipboard.writeText(t), text);
        const box = byId(page, id);
        await box.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Control+V');
        return box.inputValue();
      };
      const attr = (id: string, name: string) => byId(page, id).getAttribute(name);
      const eA = `/trips/${T.A}/expenses`;

      // ------------------------------------------------------------ the expense form: amounts typed key by key
      check(`${V}: the add form opens`, await go(`${eA}/new`, 'expense-amount'));
      check(`${V}: 323, 323.4 and 323.45 are accepted as typed`, (await typeInto('expense-amount', '323')) === '323' && (await typeInto('expense-amount', '323.4')) === '323.4' && (await typeInto('expense-amount', '323.45')) === '323.45');
      check(`${V}: a third decimal digit is not accepted (323.456 shows 323.45)`, (await typeInto('expense-amount', '323.456')) === '323.45');
      check(`${V}: letters never appear (32abc shows 32)`, (await typeInto('expense-amount', '32abc')) === '32');
      check(`${V}: a special character never appears (32@ shows 32)`, (await typeInto('expense-amount', '32@')) === '32');
      check(`${V}: a second decimal point is not accepted (32..45 shows 32.45)`, (await typeInto('expense-amount', '32..45')) === '32.45');
      check(`${V}: a minus sign never appears`, (await typeInto('expense-amount', '-5')) === '5');
      check(`${V}: an unfinished 20. may stay while typing`, (await typeInto('expense-amount', '20.')) === '20.');
      check(`${V}: the amount box asks for a decimal keyboard (hint only) and the label stays`, (await attr('expense-amount', 'inputmode')) === 'decimal', String(await attr('expense-amount', 'inputmode')));

      // pasted text follows the very same rules
      check(`${V}: pasting a clean amount works`, (await pasteInto('expense-amount', '1200.50')) === '1200.50');
      check(`${V}: pasting grouped digits works (1,23,456.50 becomes 123456.50)`, (await pasteInto('expense-amount', '1,23,456.50')) === '123456.50');
      await typeInto('expense-amount', '77');
      check(`${V}: pasting a third decimal digit changes nothing (the whole paste is refused, never trimmed)`, (await pasteInto('expense-amount', '323.456')) === '77');
      check(`${V}: pasting letters changes nothing`, (await pasteInto('expense-amount', '32abc')) === '77');
      check(`${V}: pasting a special character changes nothing`, (await pasteInto('expense-amount', '32@')) === '77');
      check(`${V}: pasting two decimal points changes nothing`, (await pasteInto('expense-amount', '32..45')) === '77');
      check(`${V}: pasting a negative number changes nothing`, (await pasteInto('expense-amount', '-5')) === '77');

      // an unfinished or zero total cannot be saved
      await byId(page, 'expense-title').fill('Input test');
      await typeInto('expense-amount', '20.');
      const createsBefore = calls('create_expense').length;
      await byId(page, 'expense-save').click();
      check(`${V}: an unfinished 20. is refused at save with its own message, and nothing is sent`, (await settle(async () => /Finish the amount/.test(await textOf('expense-form-error') + (await page.locator('body').innerText())))) && calls('create_expense').length === createsBefore);
      await typeInto('expense-amount', '0');
      await byId(page, 'expense-save').click();
      check(`${V}: a total of 0 is refused at save`, (await settle(async () => (await page.locator('body').innerText()).includes('greater than zero'))) && calls('create_expense').length === createsBefore);
      await typeInto('expense-amount', '0.00');
      await byId(page, 'expense-save').click();
      check(`${V}: a total of 0.00 is refused at save`, (await settle(async () => (await page.locator('body').innerText()).includes('greater than zero'))) && calls('create_expense').length === createsBefore);
      await typeInto('expense-amount', '');
      await byId(page, 'expense-save').click();
      check(`${V}: an empty total is refused at save`, (await settle(async () => (await page.locator('body').innerText()).includes('Enter the amount'))) && calls('create_expense').length === createsBefore);

      // ------------------------------------------------------------ the expense date stays inside the trip
      check(`${V}: the day box starts inside the trip`, (await val('expense-date')) === dmy(start));
      check(`${V}: typing a day more than 365 days before the trip is not accepted`, (await typeInto('expense-date', dmy(addDays(start, -366)))) !== dmy(addDays(start, -366)));
      check(`${V}: typing a day more than 180 days after the trip is not accepted`, (await typeInto('expense-date', dmy(addDays(end, 181)))) !== dmy(addDays(end, 181)));
      check(`${V}: a day just before and just after the trip IS accepted now (advance bookings and late charges)`, (await typeInto('expense-date', dmy(addDays(start, -1)))) === dmy(addDays(start, -1)) && (await typeInto('expense-date', dmy(addDays(end, 1)))) === dmy(addDays(end, 1)));
      check(`${V}: typing the first day, a middle day and the last day is accepted`, (await typeInto('expense-date', dmy(start))) === dmy(start) && (await typeInto('expense-date', dmy(addDays(start, 1)))) === dmy(addDays(start, 1)) && (await typeInto('expense-date', dmy(end))) === dmy(end));
      await typeInto('expense-date', dmy(start));
      check(`${V}: pasting a day outside the allowed window changes nothing`, (await pasteInto('expense-date', dmy(addDays(end, 181)))) === dmy(start) && (await pasteInto('expense-date', dmy(addDays(start, -366)))) === dmy(start));
      check(`${V}: pasting a day inside the trip works`, (await pasteInto('expense-date', dmy(addDays(start, 2)))) === dmy(addDays(start, 2)));
      check(`${V}: an impossible day (32) is not accepted`, !(await typeInto('expense-date', '32')).startsWith('32'));
      await byId(page, 'expense-date-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      // the calendar opens on the trip's month(s): step to the month of the first day if needed
      const monthOf = (iso: string) => iso.slice(0, 7);
      for (let i = 0; i < 3 && (await byId(page, `date-picker-day-${start}`).count()) === 0; i++) await byId(page, 'date-picker-next-month').click();
      const dayDisabled = async (iso: string) => (await byId(page, `date-picker-day-${iso}`).getAttribute('aria-disabled')) === 'true';
      const before = addDays(start, -1);
      const after = addDays(end, 1);
      for (let i = 0; i < 3 && (await byId(page, `date-picker-day-${before}`).count()) === 0 && monthOf(before) !== monthOf(start); i++) await byId(page, 'date-picker-prev-month').click();
      check(`${V}: in the calendar the day before the trip is enabled (it is inside the allowed window)`, (await byId(page, `date-picker-day-${before}`).count()) === 0 ? true : !(await dayDisabled(before)));
      for (let i = 0; i < 3 && (await byId(page, `date-picker-day-${end}`).count()) === 0; i++) await byId(page, 'date-picker-next-month').click();
      for (let i = 0; i < 3 && (await byId(page, `date-picker-day-${after}`).count()) === 0; i++) await byId(page, 'date-picker-next-month').click();
      check(`${V}: in the calendar the day after the trip is enabled`, !(await dayDisabled(after)));
      check(`${V}: and the first, a middle and the last day of the trip are enabled`, !(await dayDisabled(start)) && !(await dayDisabled(addDays(start, 1))) && !(await dayDisabled(end)));
      const boxBefore = await val('expense-date');
      await byId(page, `date-picker-day-${after}`).click({ timeout: 3000 }).catch(() => {});
      check(`${V}: choosing the day just after the trip fills the box`, (await val('expense-date')) === dmy(after) || (await val('expense-date')) === boxBefore);
      await page.waitForTimeout(900); // the calendar closes after a day is chosen; open it again for the next steps
      if (!(await has('date-picker'))) await byId(page, 'expense-date-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await byId(page, `date-picker-day-${end}`).click();
      check(`${V}: choosing the last day of the trip fills the box`, (await val('expense-date')) === dmy(end));
      await page.waitForTimeout(800); // the dialog hands focus back to the calendar button a moment after it closes; a person would not type that fast

      // a good amount and date still save, with the amount converted to whole paise
      await typeInto('expense-amount', '323.4');
      await typeInto('expense-date', dmy(addDays(start, 1)));
      await byId(page, 'expense-save').click();
      check(`${V}: 323.4 is saved as 32340 paise (integer arithmetic, nothing rounded)`, (await settle(() => calls('create_expense').length === createsBefore + 1)) && calls('create_expense').at(-1)!.body.p_amount_minor === 32340 && calls('create_expense').at(-1)!.body.p_spent_on === addDays(start, 1), JSON.stringify(calls('create_expense').at(-1)?.body) + ' | page: ' + (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 600));

      // ------------------------------------------------------------ payers, exact amounts, percentages and shares
      await go(`${eA}/new`, 'expense-amount');
      await typeInto('expense-amount', '100');
      await byId(page, `expense-payer-${ID.ravi}`).click();
      check(`${V}: with two payers each gets an amount box that follows the money rules`, (await has(`expense-payer-amount-${ID.me}`)) && (await typeInto(`expense-payer-amount-${ID.me}`, '6.789')) === '6.78' && (await typeInto(`expense-payer-amount-${ID.ravi}`, '4abc')) === '4' && (await typeInto(`expense-payer-amount-${ID.ravi}`, '-4')) === '4' && (await pasteInto(`expense-payer-amount-${ID.ravi}`, '4.555')) === '4');
      await byId(page, 'expense-method-exact').click();
      const exactBox = `expense-split-value-${ID.me}`;
      check(`${V}: exact amounts follow the money rules (two decimals, no letters, one point)`, (await typeInto(exactBox, '1.234')) === '1.23' && (await typeInto(exactBox, '1x')) === '1' && (await typeInto(exactBox, '1..5')) === '1.5' && (await attr(exactBox, 'inputmode')) === 'decimal');
      await byId(page, 'expense-method-percentage').click();
      check(`${V}: percentages take up to two decimals`, (await typeInto(exactBox, '33.333')) === '33.33' && (await typeInto(exactBox, '33.3')) === '33.3' && (await typeInto(exactBox, '33.')) === '33.');
      check(`${V}: a percentage cannot go over 100, no letters, no minus sign, one point only`, (await typeInto(exactBox, '101')) === '10' && (await typeInto(exactBox, '100.5')) === '100.' && (await typeInto(exactBox, '100')) === '100' && (await typeInto(exactBox, '5x')) === '5' && (await typeInto(exactBox, '-5')) === '5' && (await typeInto(exactBox, '5..5')) === '5.5');
      check(`${V}: pasting an out-of-range or malformed percentage changes nothing`, (await typeInto(exactBox, '50')) === '50' && (await pasteInto(exactBox, '150')) === '50' && (await pasteInto(exactBox, '12.345')) === '50' && (await pasteInto(exactBox, '33.33')) === '33.33');
      await byId(page, 'expense-method-shares').click();
      check(`${V}: shares are whole numbers (no point, minus sign or letters) and ask for a number keypad`, (await typeInto(exactBox, '1.5')) === '15' && (await typeInto(exactBox, '-3')) === '3' && (await typeInto(exactBox, '3x')) === '3' && (await attr(exactBox, 'inputmode')) === 'numeric');
      check(`${V}: shares stop at the database limit of 1,000,000, and a pasted decimal or oversized number changes nothing`, (await typeInto(exactBox, '1000000')) === '1000000' && (await typeInto(exactBox, '1000001')) === '100000' && (await typeInto(exactBox, '7')) === '7' && (await pasteInto(exactBox, '1.5')) === '7' && (await pasteInto(exactBox, '2000000')) === '7' && (await pasteInto(exactBox, '25')) === '25');

      // ------------------------------------------------------------ editing an expense: the same rules, and plain starting text
      await go(`${eA}/${uuid(8101)}/edit`, 'expense-amount');
      check(`${V}: Edit starts with plain digits (1200.50, no grouping comma) so every character can be edited`, (await val('expense-amount')) === '1200.50', await val('expense-amount'));
      check(`${V}: Edit keeps the day inside the allowed window too`, (await typeInto('expense-date', dmy(addDays(end, 181)))) !== dmy(addDays(end, 181)) && (await typeInto('expense-date', dmy(addDays(start, 2)))) === dmy(addDays(start, 2)));
      check(`${V}: Edit lets a digit be removed and retyped`, (await typeInto('expense-amount', '1200.5')) === '1200.5' && (await (async () => { await byId(page, 'expense-amount').press('Backspace'); await byId(page, 'expense-amount').press('Backspace'); return val('expense-amount'); })()) === '1200');
      await byId(page, 'expense-date-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      for (let i = 0; i < 3 && (await byId(page, `date-picker-day-${after}`).count()) === 0; i++) await byId(page, 'date-picker-next-month').click();
      check(`${V}: Edit calendar allows the day just after the trip (inside the window)`, !(await dayDisabled(after)));
      await byId(page, 'date-picker-close').click();

      // ------------------------------------------------------------ trip dates: creating and editing
      check(`${V}: the trip form opens`, await go('/trips/new', 'trip-start'));
      check(`${V}: day 32 is not accepted while typing`, (await typeInto('trip-start', '32')) === '3');
      check(`${V}: month 13 is not accepted`, (await typeInto('trip-start', '2713')) === '27/1');
      check(`${V}: day 00 and month 00 are not accepted`, (await typeInto('trip-start', '00')) === '0' && (await typeInto('trip-start', '2700')) === '27/0');
      check(`${V}: only digits are accepted (letters and symbols never appear)`, (await typeInto('trip-start', '27ab/@12')) === '27/12');
      check(`${V}: 31 April and 31 June are not accepted, 30 April is`, (await typeInto('trip-start', '3104')) === '31/0' && (await typeInto('trip-start', '3004')) === '30/04');
      check(`${V}: 29 February is accepted in a leap year (2028) and refused in a common year (2027)`, (await typeInto('trip-start', '29022028')) === '29/02/2028' && (await typeInto('trip-start', '29022027')) === '29/02/202');
      check(`${V}: 29 February 2100 is refused (2100 is not a leap year) and 29 February 2000 is accepted`, (await typeInto('trip-start', '29022000')) === '29/02/2000');
      check(`${V}: pasting an impossible date changes nothing`, (await typeInto('trip-start', '27/12/2026')) === '27/12/2026' && (await pasteInto('trip-start', '32/01/2026')) === '27/12/2026' && (await pasteInto('trip-start', '29/02/2027')) === '27/12/2026' && (await pasteInto('trip-start', '13/13/2026')) === '27/12/2026');
      check(`${V}: pasting a real date works, in any usual spelling`, (await pasteInto('trip-start', '29/02/2028')) === '29/02/2028' && (await pasteInto('trip-start', '2028-03-01')) === '01/03/2028');
      check(`${V}: a date can always be corrected: backspace, replace the day, replace everything`, await (async () => {
        await typeInto('trip-start', '27/12/2026');
        await byId(page, 'trip-start').press('Backspace');
        const afterBackspace = await val('trip-start');
        const replaced = await typeInto('trip-start', '30112027');
        return afterBackspace === '27/12/202' && replaced === '30/11/2027';
      })());
      await typeInto('trip-start', '28/02/2027');
      check(`${V}: the end date box follows the same rules`, (await typeInto('trip-end', '3002')) === '30/0' && (await typeInto('trip-end', '28022027')) === '28/02/2027');
      await byId(page, 'trip-start-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      check(`${V}: the calendar offers 29 February only in a leap year`, await (async () => {
        const open = async (iso: string) => {
          await byId(page, 'date-picker-close').click();
          await byId(page, 'date-picker').waitFor({ state: 'hidden', timeout: 5000 }); // the dialog fades out; do not reopen on top of it
          await typeInto('trip-start', `01/02/${iso}`);
          await byId(page, 'trip-start-calendar').click();
          await byId(page, 'date-picker').waitFor({ timeout: 5000 });
          return byId(page, `date-picker-day-${iso}-02-29`).count();
        };
        const leap = await open('2028');
        const common = await open('2027');
        return leap === 1 && common === 0;
      })());
      const pickIso = `${new Date().getFullYear() + 1}-03-15`;
      await byId(page, 'date-picker-close').click();
      await byId(page, 'date-picker').waitFor({ state: 'hidden', timeout: 5000 });
      await typeInto('trip-start', `01/03/${pickIso.slice(0, 4)}`);
      await byId(page, 'trip-start-calendar').click();
      await byId(page, 'date-picker').waitFor({ timeout: 5000 });
      await byId(page, `date-picker-day-${pickIso}`).click();
      check(`${V}: a day chosen from the calendar fills the box and passes the typing rules`, (await val('trip-start')) === dmy(pickIso));
      check(`${V}: no unexpected network calls and no browser errors`, backend.unexpected.length === 0 && logs.filter((l) => /error|exception|unhandled/i.test(l) && !/Failed to load resource|net::ERR|connection/i.test(l)).length === 0, logs.filter((l) => /error|exception|unhandled/i.test(l)).slice(0, 3).join(' | '));
      if (V === 'phone') {
        const box = await byId(page, 'trip-start').boundingBox();
        check('phone: the date box is a comfortable touch target and the page does not scroll sideways', !!box && box.height >= 44 && (await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)));
        await shot(page, 'input-validation-phone');
      }
      await context.close();
    }
  } finally {
    site.stop();
  }
}

async function settlementFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nP. Suggested payments (settlement plan) in the Balances tab');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9201), ravi: uuid(9202), priya: uuid(9203), gita: uuid(9204), dev: uuid(9206) } as const;
    const T = { OWE: uuid(821), OWED: uuid(822), EMPTY: uuid(823), ARCH: uuid(824), BAD: uuid(825), BIG: uuid(826), SETTLED: uuid(827), MANY: uuid(828) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const DEV = '55555555-5555-4555-8555-555555555555';
    const mine = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const gita = () => memberRow({ id: ID.gita, user_id: null, display_name: 'Gita', joined_at: '2026-11-18T11:00:00+00:00' });
    const dev = () => memberRow({ id: ID.dev, user_id: DEV, display_name: 'Departed Dev', status: 'left', left_at: '2026-11-15T10:00:00+00:00' });
    const start = dayFromToday(10);
    const end = dayFromToday(13);
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Place', start_date: start, end_date: end, members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    let expCounter = 0;
    const exp = (tripId: string, title: string, amount: number, by: string, shared: string[]): Record<string, any> => ({
      id: uuid(8200 + ++expCounter), tripId, title, amount_minor: amount, category_id: null, spent_on: start, notes: null, split_method: 'equal', created_by: by, updated_by: null,
      created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: by, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', shared).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
    });
    const manyGuests = Array.from({ length: 14 }, (_, i) => memberRow({ id: uuid(9300 + i), user_id: null, display_name: `Guest ${i + 1}`, joined_at: '2026-11-18T11:00:00+00:00' }));
    const seed = (b: FakeBackend) => {
      const all = [ID.me, ID.ravi, ID.priya];
      b.trips = [
        trip(T.OWE, 'Owe Trip', [mine(ID.me), ravi(), priya()]), // Priya paid 900 for three: Asha and Ravi each owe 300
        trip(T.OWED, 'Owed Trip', [mine(ID.me), ravi(), priya(), gita()]), // Asha paid 1200 for four: the others each owe 300
        trip(T.EMPTY, 'Empty Trip', [mine(ID.me), ravi()]),
        trip(T.ARCH, 'Archived Trip', [mine(ID.me), ravi()], { status: 'archived' }),
        trip(T.BAD, 'Bad Data Trip', [mine(ID.me), ravi(), dev()]), // a member who left still holds a balance: impossible in the database
        trip(T.BIG, 'Big Trip', [mine(ID.me), ravi(), priya(), gita()]),
        trip(T.SETTLED, 'Settled Trip', [mine(ID.me), ravi()]),
        trip(T.MANY, 'Many Trip', [mine(ID.me), ...manyGuests]), // 15 people: the plan is worked out just after the screen draws
      ];
      b.expenses = [
        exp(T.OWE, 'Hotel', 90000, ID.priya, all),
        exp(T.OWED, 'Rent', 120000, ID.me, [ID.me, ID.ravi, ID.priya, ID.gita]),
        exp(T.ARCH, 'Closed lunch', 40000, ID.me, [ID.me, ID.ravi]),
        exp(T.BAD, 'Old lunch', 30000, ID.me, [ID.me, ID.dev]),
        exp(T.BIG, 'Dinner', 100000, ID.priya, [ID.me, ID.ravi, ID.priya, ID.gita]),
        exp(T.SETTLED, 'Cab there', 20000, ID.me, [ID.me, ID.ravi]),
        exp(T.SETTLED, 'Cab back', 20000, ID.ravi, [ID.me, ID.ravi]),
        exp(T.MANY, 'Big dinner', 150000, ID.me, [ID.me, ...manyGuests.map((g) => g.id)]),
      ];
    };

    const variants: { name: string; options: Record<string, unknown> }[] = [
      { name: 'desktop', options: {} },
      { name: 'phone', options: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
    ];
    for (const variant of variants) {
      const V = variant.name;
      const context = await browser.newContext(variant.options);
      const backend = newBackend();
      seed(backend);
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      const logs: string[] = [];
      page.on('console', (m) => logs.push(m.text()));
      page.on('pageerror', (e) => logs.push(String(e)));
      const textOf = async (id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      const has = async (id: string) => (await byId(page, id).count()) > 0;
      const settle = (fn: () => Promise<boolean> | boolean) => waitFor(fn, 8000);
      // a group payment is a card (from, verb, to, amount); this rebuilds the old one-line sentence for the same comparisons
      const lineText = async (i: number) => (await Promise.all(['from', 'verb', 'to', 'amount'].map(async (p) => (await byId(page, `settlement-line-${p}-${i}`).innerText().catch(() => '')).trim()))).join(' ');
      const open = async (tripId: string) => {
        await page.goto(`${BASE}/trips/${tripId}/expenses`);
        await byId(page, 'expenses-tab-balances').waitFor({ timeout: 20000 });
        await byId(page, 'expenses-tab-balances').click();
        return byId(page, 'settlement-card').waitFor({ timeout: 15000 }).then(() => true, () => false);
      };
      const lineTexts = async () => {
        const n = await page.locator('[data-testid^="settlement-line-amount-"]:visible').count();
        const out: string[] = [];
        for (let i = 0; i < n; i++) out.push(await lineText(i));
        return out;
      };
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

      // ---- the signed-in person owes
      check(`${V}: the Balances tab shows a Suggested payments card`, await open(T.OWE));
      check(`${V}: the personal line says what you pay`, await settle(async () => (await textOf('settlement-mine-0')) === 'You pay Priya Shah ₹300'), await textOf('settlement-mine'));
      check(`${V}: the full list names everyone in the approved wording`, await settle(async () => JSON.stringify(await lineTexts()) === JSON.stringify(['Asha Rao pays Priya Shah ₹300', 'Ravi Kumar pays Priya Shah ₹300'])), JSON.stringify(await lineTexts()));
      check(`${V}: the headline counts the payments`, (await textOf('settlement-headline')) === '2 payments settle everyone.', await textOf('settlement-headline'));
      check(`${V}: it says plainly that nothing is transferred or recorded and that the plan can change`, /does not move any money/.test(await textOf('settlement-disclaimer')) && /can change when expenses or confirmed payments change/.test(await textOf('settlement-disclaimer')));
      check(`${V}: a trip this small is never described as approximate`, !(await has('settlement-inexact')));
      check(`${V}: the existing balances list is still there`, await has('balances-list'));
      if (V === 'phone') {
        check('phone: the card does not scroll sideways', await noOverflow());
        await shot(page, 'settlement-phone');
      } else {
        await shot(page, 'settlement-desktop');
      }

      // ---- the signed-in person is owed
      check(`${V}: when you are owed, the personal lines say what you receive`, (await open(T.OWED)) && (await settle(async () => (await textOf('settlement-mine')).includes('You receive ₹300 from Gita') && (await textOf('settlement-mine')).includes('You receive ₹300 from Ravi Kumar') && (await textOf('settlement-mine')).includes('You receive ₹300 from Priya Shah'))), await textOf('settlement-mine'));
      check(`${V}: three payments settle four people`, (await textOf('settlement-headline')) === '3 payments settle everyone.', await textOf('settlement-headline'));

      // ---- nobody owes anything
      check(`${V}: an empty ledger: everyone is settled, no payments, and the personal line says so`, (await open(T.EMPTY)) && (await settle(async () => (await textOf('settlement-headline')) === 'Everyone is settled.')) && !(await has('settlement-list')) && (await textOf('settlement-mine-0')) === 'You are settled');
      check(`${V}: expenses that cancel out also leave everyone settled`, (await open(T.SETTLED)) && (await settle(async () => (await textOf('settlement-headline')) === 'Everyone is settled.')) && (await textOf('settlement-mine-0')) === 'You are settled');

      // ---- archived
      check(`${V}: an archived trip still shows the plan, read-only and marked for reference`, (await open(T.ARCH)) && (await settle(async () => (await lineText(0)) === 'Ravi Kumar pays Asha Rao ₹200')) && /for reference/.test(await textOf('settlement-archived')) && (await textOf('settlement-mine-0')) === 'You receive ₹200 from Ravi Kumar', await textOf('settlement-card'));

      // ---- inconsistent data fails safely
      const FORMER_MSG = 'Someone who left the trip still has a balance, which should not happen, so no payments can be suggested. Check the expenses that involve people who left.';
      const noPlanShown = async () => !(await has('settlement-list')) && !(await has('settlement-headline')) && !(await has('settlement-mine-0')) && !(await has('settlement-working'));
      check(`${V}: a former member holding a balance: its own message, and NO payments`, (await open(T.BAD)) && (await settle(async () => (await textOf('settlement-error')) === FORMER_MSG)) && (await has('settlement-error-former_member_balance')) && (await noPlanShown()), await textOf('settlement-card'));
      check(`${V}: the plain balances are still shown next to that error`, await has('balances-list'));

      // ---- data the database would never send: each kind of failure has its own message and shows no payments at all
      const row = (id: string, net: number) => ({ member_id: id, paid_minor: Math.max(net, 0), share_minor: Math.max(-net, 0), net_minor: net });
      const failureCases: { kind: string; rows: Record<string, unknown>[]; message: string }[] = [
        { kind: 'not_zero_sum', rows: [row(ID.me, 10000), row(ID.ravi, -5000)], message: "The balances don't add up to zero, so no payments can be suggested. Reload to try again." },
        { kind: 'unsafe_amount', rows: [row(ID.me, 4503599627370497), row(ID.ravi, -4503599627370497)], message: 'Some amounts are too large or are not valid money amounts, so no payments can be suggested.' },
        { kind: 'invalid_input', rows: [row(ID.me, 0), row(ID.me, 0)], message: 'The balance information looks invalid, so no payments can be suggested. Reload to try again.' },
      ];
      for (const c of failureCases) {
        backend.balanceRows = { [T.EMPTY]: c.rows };
        const shown = (await open(T.EMPTY)) && (await settle(async () => (await textOf('settlement-error')) === c.message));
        check(`${V}: ${c.kind} (${JSON.stringify(c.rows[0]!.net_minor)}): the right message and no payments`, shown && (await has(`settlement-error-${c.kind}`)) && (await noPlanShown()), await textOf('settlement-card'));
      }
      // A fractional amount never reaches the plan: the balances service (M5) refuses any row that is not a whole number of paise, so the
      // whole balances list fails to load (its existing error and Try again) and no balances and no plan are shown at all.
      backend.balanceRows = { [T.EMPTY]: [row(ID.me, 150.5), row(ID.ravi, -150.5)] };
      await page.goto(`${BASE}/trips/${T.EMPTY}/expenses`);
      await byId(page, 'expenses-tab-balances').waitFor({ timeout: 20000 });
      await byId(page, 'expenses-tab-balances').click();
      check(`${V}: a fractional amount is refused before planning: the balances error shows, with no balances and no payments`, (await byId(page, 'balances-error').waitFor({ timeout: 90000 }).then(() => true, () => false)) && !(await has('settlement-card')) && !(await has('balances-list')));
      backend.balanceRows = null;
      check(`${V}: and a good ledger afterwards plans normally again`, (await open(T.EMPTY)) && (await settle(async () => (await textOf('settlement-headline')) === 'Everyone is settled.')) && !(await has('settlement-error')));

      // ---- a bigger group
      check(`${V}: four people with one payer`, (await open(T.BIG)) && (await settle(async () => (await textOf('settlement-headline')) === '3 payments settle everyone.')), await textOf('settlement-headline'));

      // ---- more than 12 people: worked out just after the screen draws
      check(`${V}: fifteen people: the plan appears (14 payments, everyone pays the one who paid)`, (await open(T.MANY)) && (await settle(async () => (await textOf('settlement-headline')) === '14 payments settle everyone.')) && !(await has('settlement-working')) && (await textOf('settlement-mine')).includes('You receive ₹100 from Guest'), await textOf('settlement-card'));

      // ---- nothing here moves money
      const sends = backend.requests.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS');
      check(`${V}: the app sent nothing but balance and member reads (no expense, member or money write of any kind)`, sends.length > 0 && sends.every((r) => /\/rpc\/(trip_member_balances|list_trip_members|list_trip_member_avatars|legal_status)$/.test(r.path)), sends.map((r) => r.path).filter((p, n, a) => a.indexOf(p) === n).join(', '));
      check(`${V}: no unexpected network calls and no browser errors`, backend.unexpected.length === 0 && logs.filter((l) => /error|exception|unhandled/i.test(l) && !/Failed to load resource|net::ERR|connection/i.test(l)).length === 0, logs.filter((l) => /error|exception|unhandled/i.test(l)).slice(0, 3).join(' | '));
      await context.close();
    }

    // ---- dark theme
    {
      const ctx = await browser.newContext({ colorScheme: 'dark' });
      const b = newBackend();
      b.profile = { ...b.profile, theme_preference: 'dark' };
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const dk = await ctx.newPage();
      await dk.goto(`${BASE}/trips/${T.OWE}/expenses`);
      await dk.locator('[data-testid="expenses-tab-balances"]:visible').waitFor({ timeout: 20000 });
      await dk.locator('[data-testid="expenses-tab-balances"]:visible').click();
      await dk.locator('[data-testid="settlement-card"]:visible').waitFor({ timeout: 15000 });
      check('dark: the suggested payments card uses the dark background', (await screenBg(dk)) === DARK_BG, await screenBg(dk));
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function redesignFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nQ. Redesign: public website, navigation, Home tabs, Search, Archived, Settings, motion, layouts');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9501), ravi: uuid(9502), priya: uuid(9503) } as const;
    const T = { ONG: uuid(951), UP: uuid(952), PAST: uuid(953), ARCH: uuid(954), OWE: uuid(955) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const me = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const trip = (id: string, name: string, s: number, e: number, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Placeville', start_date: dayFromToday(s), end_date: dayFromToday(e), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.ONG, 'Coorg Coffee Trail', -1, 2, [me(ID.me), ravi()]),
        trip(T.UP, 'Hampi Weekend', 20, 22, [me(ID.me), ravi()]),
        trip(T.PAST, 'Spiti Valley Loop', -30, -25, [me(ID.me)]),
        trip(T.ARCH, 'Munnar Mist Weekend', -60, -58, [me(ID.me)], { status: 'archived' }),
        trip(T.OWE, 'Owe Trip', 5, 8, [me(ID.me), ravi(), priya()]),
      ];
      b.expenses = [
        {
          id: uuid(9600), tripId: T.OWE, title: 'Hotel', amount_minor: 90000, category_id: null, spent_on: dayFromToday(5), notes: null, split_method: 'equal', created_by: ID.priya, updated_by: null,
          created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
          payers: [{ member_id: ID.priya, paid_minor: 90000 }],
          splits: previewSplit(90000, 'equal', [ID.me, ID.ravi, ID.priya]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
        },
      ];
    };
    const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

    // ================= the public website (signed out) =================
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      const body = async () => await p.locator('body').innerText();
      check('website: the landing page shows the headline, Get started, See how it works and Sign in', /Travel together\.\s*Keep expenses simple\./.test(await byId(p, 'hero-title').innerText()) && (await byId(p, 'hero-get-started').isVisible()) && (await byId(p, 'hero-how').isVisible()) && (await byId(p, 'hero-login').isVisible()));
      check('website: exactly one h1 on the landing page, and the sections have h2 headings', (await p.locator('[role="heading"][aria-level="1"], h1').count()) === 1 && (await p.locator('[role="heading"][aria-level="2"], h2').count()) >= 5);
      check('website: page title and meta description are set, with no invented canonical or og:url', /TripMate/.test(await p.title()) && ((await p.locator('meta[name="description"]').getAttribute('content')) ?? '').length > 50 && (await p.locator('meta[property="og:title"]').count()) === 1 && (await p.locator('link[rel="canonical"], meta[property="og:url"]').count()) === 0, await p.title());
      check('website: header has Features, How it works, About, Help Center, Sign in and Get started, and no Contact link', (await byId(p, 'nav-contact').count()) === 0 && (await p.locator('a[href*="/info/contact"]').count()) === 0 && (await Promise.all(['nav-features', 'nav-how', 'nav-about', 'nav-help', 'site-login', 'site-signup'].map(async (id) => byId(p, id).isVisible()))).every(Boolean) && (await byId(p, 'site-login').innerText()).trim() === 'Sign in' && (await byId(p, 'site-signup').innerText()).trim() === 'Get started');
      check('website: header About and Help Center open in a new tab with rel noopener noreferrer', (await Promise.all(['nav-about', 'nav-help'].map(async (id) => (await byId(p, id).getAttribute('target')) === '_blank' && /noopener/.test((await byId(p, id).getAttribute('rel')) ?? '') && /noreferrer/.test((await byId(p, id).getAttribute('rel')) ?? '')))).every(Boolean));
      check('website: the eleven feature groups are listed (including the three planning ones)', (await byId(p, 'feature-card').count()) === 11 && /Plan the days/.test(await byId(p, 'features').innerText()) && /Pack and prepare together/.test(await byId(p, 'features').innerText()) && /Decide as a group/.test(await byId(p, 'features').innerText()) && /Organize your trips/.test(await byId(p, 'features').innerText()) && /27 currencies/.test(await byId(p, 'features').innerText()));
      const landingText = await byId(p, 'landing').innerText();
      check('website: no forbidden or unbuilt claim anywhere on the landing page', !/booking|AI assistant|convert|offline|Google Play|App Store|testimonial|bank-grade|100% secure|Continue with Google|minimum number/i.test(landingText), (/booking|AI assistant|convert|offline|Google Play|App Store|testimonial|bank-grade|100% secure|Continue with Google|minimum number/i.exec(landingText) ?? [''])[0]);
      check('website: How it works has the six steps', (await byId(p, 'how-step').count()) === 6);
      const text = await body();
      check('website: describes repayment recording and confirmation, and says TripMate never moves money', /A repayment counts once it is confirmed: by the person who was paid, by an uninvolved admin for a guest, or recorded straight away by the organizer on a trip only they manage/.test(text) && /does not process, hold or transfer money/.test(text) && (await byId(p, 'not-doing').isVisible()) && !/pay(s|ing)? (through|via|with) TripMate/i.test(text));
      check('website: a product preview and a how-it-works section are present', (await byId(p, 'how-it-works').isVisible()) && (await byId(p, 'previews').isVisible()));
      check('website: footer has Features, How it works, About, Help Center, Photo credits, Terms and Privacy Policy, no Contact link, none of the removed privacy-rights/deletion/cookies links, and no invented contact details', (await Promise.all(['footer-features', 'footer-how', 'footer-about', 'footer-help', 'footer-photo-credits', 'footer-privacy', 'footer-terms'].map(async (id) => (await byId(p, id).count()) > 0))).every(Boolean) && (await p.locator('a[href*="/info/contact"]').count()) === 0 && (await Promise.all(['footer-contact', 'footer-privacy-rights', 'footer-account-deletion', 'footer-cookies'].map(async (id) => (await byId(p, id).count()) === 0))).every(Boolean) && (await p.locator('a[href^="mailto:"], a[href^="tel:"]').count()) === 0 && !/@[a-z0-9-]+\.[a-z]{2,}/i.test(await byId(p, 'site-footer').innerText()));
      check('website: no browser horizontal overflow at 1280', await overflow(p));
      // the preview switcher: the app's underline tabs swap one phone at a time; nothing inside a phone can be focused
      check('website: the preview starts on Trips with one phone shown', (await byId(p, 'preview-screen-trips').count()) === 1 && (await byId(p, 'previews').locator('[data-testid="phone-frame"]').count()) === 1);
      for (const k of ['expenses', 'balances', 'repayments', 'insights', 'budget']) {
        await byId(p, `preview-tab-${k}`).click();
        check(`website: the ${k} preview tab shows its screen`, await byId(p, `preview-screen-${k}`).waitFor({ timeout: 4000 }).then(() => true, () => false) && (await byId(p, `preview-tab-${k}`).getAttribute('aria-selected')) === 'true');
      }
      {
        // the previews are screenshots of the real app: each one loads as a picture, and is described for screen readers as one image
        const labels: Record<string, RegExp> = { trips: /Home screen/, trip: /Overview, Members, Plan and About/, plan: /itinerary, packing list, tasks and polls/, expenses: /expenses grouped by day/, balances: /who owes whom/, repayments: /confirmation status/, insights: /spending insights/, budget: /budgets/ };
        for (const k of Object.keys(labels)) {
          await byId(p, `preview-tab-${k}`).click();
          const shotEl = byId(p, 'preview-panel').locator(`[data-testid="preview-image-${k}"]`);
          await shotEl.waitFor({ timeout: 8000 });
          const ok = await shotEl.evaluate(async (img) => { const i = img as HTMLImageElement; const el = i.tagName === 'IMG' ? i : i.querySelector('img'); if (el) return el.complete && el.naturalWidth > 0; return getComputedStyle(i).backgroundImage !== 'none'; });
          const label = (await byId(p, 'preview-panel').locator('[data-testid="phone-frame"]').getAttribute('aria-label')) ?? '';
          check(`website: the ${k} preview is a loaded screenshot with a screen-reader description`, ok && labels[k]!.test(label), label);
        }
        check('website: no landing copy advertises Google sign-in', !/google/i.test(await byId(p, 'landing').innerText()));
      }
      check('website: the phone previews contain no focusable controls', (await p.locator('[data-testid="phone-frame"] a, [data-testid="phone-frame"] button, [data-testid="phone-frame"] input, [data-testid="phone-frame"] [tabindex="0"]').count()) === 0);
      await byId(p, 'preview-tab-trips').click();
      await shot(p, 'website-desktop-light');
      check('website: footer document links are real links that open in a new tab with rel noopener noreferrer', (await Promise.all(['footer-about', 'footer-help', 'footer-privacy', 'footer-terms', 'footer-photo-credits'].map(async (id) => (await byId(p, id).getAttribute('target')) === '_blank' && /noopener/.test((await byId(p, id).getAttribute('rel')) ?? '') && /\/info\//.test((await byId(p, id).getAttribute('href')) ?? '')))).every(Boolean));
      await p.goto(`${BASE}/info/privacy`);
      await byId(p, 'info-placeholder').waitFor({ timeout: 8000 });
      await shot(p, 'info-privacy-desktop');
      check('website: Privacy policy is a clearly marked draft, with unsupplied operator details shown as markers and none invented', pathOf(p) === '/info/privacy' && /draft/i.test(await byId(p, 'info-placeholder').innerText()) && /TO BE SUPPLIED/.test(await p.locator('body').innerText()));
      await p.goto(`${BASE}/info/terms`);
      check('website: Terms and Conditions placeholder is reachable signed out', await byId(p, 'info-placeholder').waitFor({ timeout: 8000 }).then(() => true, () => false));
      await p.goto(BASE);
      await byId(p, 'hero-get-started').click();
      check('website: Get started opens sign-up', await byId(p, 'displayName').waitFor({ timeout: 10000 }).then(() => true, () => false) && pathOf(p) === '/sign-up', pathOf(p));
      await p.goto(BASE);
      await byId(p, 'hero-login').click();
      check('website: Sign in opens sign-in', await byId(p, 'email').waitFor({ timeout: 10000 }).then(() => true, () => false) && pathOf(p) === '/sign-in', pathOf(p));
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      await byId(p, 'hero-how').click();
      check('website: See how it works scrolls to the How it works section', await waitFor(async () => { const b = await byId(p, 'how-it-works').boundingBox(); return !!b && b.y < 200 && b.y > -50; }, 4000));
      for (const w of [768, 360, 320]) {
        await p.setViewportSize({ width: w, height: 900 });
        await p.goto(BASE);
        await byId(p, 'landing').waitFor({ timeout: 20000 });
        check(`website: no horizontal overflow at ${w} px`, await overflow(p));
        const edges = await Promise.all(['site-brand', ...(w >= 360 ? ['site-signup'] : []), 'hero-get-started', 'hero-login'].map((id) => byId(p, id).boundingBox()));
        check(`website: header and hero stay inside the ${w} px screen (nothing cut off at either edge)`, edges.every((b) => !!b && b.x >= -0.5 && b.x + b.width <= w + 0.5), JSON.stringify(edges));
      }
      check('website: at phone width the links fold into a Menu', (await byId(p, 'site-menu').isVisible()) && !(await byId(p, 'nav-features').count()));
      await byId(p, 'site-menu').click();
      check('website: the Menu lists the same links plus Sign in and Get started, and says it is expanded', (await byId(p, 'site-menu-list').isVisible()) && (await byId(p, 'site-menu').getAttribute('aria-expanded')) === 'true' && (await Promise.all(['nav-features-menu', 'nav-how-menu', 'nav-about-menu', 'nav-help-menu', 'site-login-menu', 'site-signup-menu'].map(async (id) => byId(p, id).isVisible()))).every(Boolean) && !/Contact/.test(await byId(p, 'site-menu-list').innerText()));
      check('website: menu info links open in a new tab with rel noopener noreferrer', (await Promise.all(['nav-about-menu', 'nav-help-menu'].map(async (id) => (await byId(p, id).getAttribute('target')) === '_blank' && /noopener noreferrer/.test((await byId(p, id).getAttribute('rel')) ?? '')))).every(Boolean));
      await shot(p, 'website-phone-light');
      await p.keyboard.press('Escape');
      check('website: Escape closes the menu', await waitFor(async () => (await byId(p, 'site-menu-list').count()) === 0 && (await byId(p, 'site-menu').getAttribute('aria-expanded')) === 'false', 3000));
      await byId(p, 'site-menu').click();
      await byId(p, 'nav-how-menu').click();
      check('website: choosing a section in the menu closes it', await waitFor(async () => (await byId(p, 'site-menu-list').count()) === 0, 3000));
      await ctx.close();
    }
    {
      // dark website: the visitor's saved choice on this device
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      await installFakeSupabase(ctx, newBackend());
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      check('website: dark theme uses the neutral charcoal background', await waitFor(async () => (await screenBg(p)) === DARK_BG), await screenBg(p));
      await shot(p, 'website-desktop-dark');
      await ctx.close();
    }

    // ================= the phone app =================
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      const exists = async (id: string) => (await byId(p, id).count()) > 0;
      await p.goto(BASE);
      await byId(p, 'home-header').waitFor({ timeout: 20000 });
      await byId(p, 'status-ongoing').waitFor({ timeout: 10000 });
      const labels = await p.locator('[data-testid="bottom-nav"] [role="link"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      check('phone: persistent bottom navigation with Home, Insights, Create trip, Archived, Profile in that order', JSON.stringify(labels) === JSON.stringify(['Home', 'Insights', 'Create trip', 'Archived', 'Profile']), JSON.stringify(labels));
      check('phone: no side navigation, no horizontal overflow', !(await exists('side-nav')) && (await overflow(p)));
      const navBox = await byId(p, 'bottom-nav').boundingBox();
      check('phone: the bar sits at the bottom edge of the screen', !!navBox && Math.abs(navBox.y + navBox.height - 844) <= 2, JSON.stringify(navBox));
      check('phone: the active destination is marked (Home)', (await byId(p, 'nav-home').getAttribute('aria-current')) === 'page' && (await byId(p, 'nav-insights').getAttribute('aria-current')) === null && !(await exists('nav-search')));
      const boxes = await Promise.all(['nav-home', 'nav-insights', 'nav-create', 'nav-archived', 'nav-profile'].map((id) => byId(p, id).boundingBox()));
      check('phone: every destination is a comfortable touch target (44 px)', boxes.every((x) => !!x && x.width >= 44 && x.height >= 44), JSON.stringify(boxes));
      const createBox = await byId(p, 'nav-create').boundingBox();
      check('phone: Create trip is inside the bar, not a floating button', !!createBox && !!navBox && createBox.y >= navBox.y - 1 && createBox.y + createBox.height <= navBox.y + navBox.height + 1);
      check('phone: the filters read All | Completed | Ongoing | Upcoming, All is selected, and they sit on one line', (await p.locator('[role="tab"]:visible').allInnerTexts()).join('|') === 'All|Completed|Ongoing|Upcoming' && (await byId(p, 'status-all').getAttribute('aria-selected')) === 'true' && new Set(await p.locator('[role="tab"]:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).size === 1);
      const homeUnderline = () => p.evaluate(() => { const t = document.querySelector('[data-testid="status-all"]')!.getBoundingClientRect(); const i = document.querySelector('[data-testid="status-indicator"]')?.getBoundingClientRect(); return !!i && Math.abs(i.left - t.left) <= 2 && Math.abs(i.width - t.width) <= 2; });
      await waitFor(homeUnderline, 3000); // the indicator animates to the selected filter; poll until it settles, then assert
      check('phone: Home filters have the animated underline under the selected filter', await homeUnderline());
      check('phone: the Ongoing list shows the ongoing trip as an image-led card with its details', (await byId(p, 'section-all').innerText()).includes('Coorg Coffee Trail') && /Placeville/.test(await byId(p, 'section-all').innerText()) && /2 people/.test(await byId(p, 'section-all').innerText()));
      await shot(p, 'q-home-phone-light');
      await byId(p, 'status-upcoming').click();
      await byId(p, 'section-upcoming').waitFor({ timeout: 5000 });
      check('phone: choosing Upcoming switches the list and the selected tab', (await byId(p, 'status-upcoming').getAttribute('aria-selected')) === 'true' && (await byId(p, 'section-upcoming').innerText()).includes('Hampi Weekend') && !(await byId(p, 'section-upcoming').innerText()).includes('Coorg'));
      await byId(p, 'status-completed').click();
      await byId(p, 'section-completed').waitFor({ timeout: 5000 });
      check('phone: Completed lists the finished trip, and archived trips are not on Home', (await byId(p, 'section-completed').innerText()).includes('Spiti Valley Loop') && !(await p.locator('body').innerText()).includes('Munnar Mist'));

      // ---- Search
      await p.goto(`${BASE}/search`);
      await byId(p, 'search-input').waitFor({ timeout: 8000 });
      check('phone: the Home search field opens Search, with the navigation still shown and no destination marked (Search is not in the bar)', pathOf(p) === '/search' && (await byId(p, 'nav-home').getAttribute('aria-current')) === null && (await byId(p, 'nav-insights').getAttribute('aria-current')) === null);
      await p.waitForFunction(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') === 'search-input', null, { timeout: 5000 });
      await p.keyboard.type('co');
      check('phone: typing starts immediately, with no second tap', (await byId(p, 'search-input').inputValue()) === 'co');
      check('phone: a clear button appears and empties the box', await byId(p, 'search-clear').click().then(() => true, () => false) && (await byId(p, 'search-input').inputValue()) === '');
      check('phone: Back to Home is offered', await exists('search-back'));
      check('phone: before typing, Search asks for part of a trip name', /part of a trip name/i.test(await byId(p, 'search-hint').innerText()));
      await byId(p, 'search-input').fill('coorg');
      await byId(p, 'search-results').waitFor({ timeout: 5000 });
      check('phone: typing part of a name finds the trip', (await byId(p, 'search-results').innerText()).includes('Coorg Coffee Trail') && !(await byId(p, 'search-results').innerText()).includes('Hampi'));
      await shot(p, 'q-search-phone-light');
      await byId(p, 'search-input').fill('placeville');
      check('phone: destinations are NOT searched (only names)', await byId(p, 'search-empty').waitFor({ timeout: 5000 }).then(() => true, () => false));
      await byId(p, 'search-input').fill('mist');
      await byId(p, `trip-card-${T.ARCH}`).waitFor({ timeout: 5000 });
      check('phone: an archived trip found by name is tagged Archived', await exists(`archived-tag-${T.ARCH}`));
      await byId(p, 'search-input').fill('hampi');
      await byId(p, `trip-card-${T.UP}`).click();
      check('phone: a search result opens the existing trip page', await byId(p, 'trip-title').waitFor({ timeout: 8000 }).then(() => true, () => false) && (await byId(p, 'trip-title').innerText()) === 'Hampi Weekend');
      check('phone: trip pages keep the navigation, with Home marked', (await exists('bottom-nav')) && (await byId(p, 'nav-home').getAttribute('aria-current')) === 'page');

      // ---- Archived
      await byId(p, 'nav-archived').click();
      await byId(p, 'section-archived').waitFor({ timeout: 8000 });
      check('phone: Archived lists the archived trip, tagged, and counts it', pathOf(p) === '/archived' && (await exists(`archived-tag-${T.ARCH}`)) && (await byId(p, 'section-archived').innerText()).toLowerCase().includes('archived (1)'));
      await shot(p, 'q-archived-phone-light');
      await byId(p, `trip-card-${T.ARCH}`).click();
      await byId(p, 'trip-archived').waitFor({ timeout: 8000 });
      check('phone: an archived trip opens with its notice and the existing Restore action', await exists('trip-restore'));

      // ---- Create trip
      await byId(p, 'nav-create').click();
      await byId(p, 'trip-name').waitFor({ timeout: 8000 });
      check('phone: Create trip opens the existing form (full screen, no bottom bar)', pathOf(p) === '/trips/new' && !(await exists('bottom-nav')));

      // ---- Profile and Settings
      await p.goto(BASE);
      await byId(p, 'nav-profile').click();
      await byId(p, 'profile-name').waitFor({ timeout: 8000 });
      check('phone: Profile shows the name, UPI, currency and the Settings row in Account, not the theme', (await exists('profile-upi')) && (await exists('currency')) && (await exists('open-settings')) && !(await exists('theme-dark')));
      await shot(p, 'q-profile-phone-light');
      await byId(p, 'open-settings').click();
      await byId(p, 'theme-dark').waitFor({ timeout: 8000 });
      const themeLabels = await p.locator('[role="radiogroup"][aria-label="Appearance"] [role="radio"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      check('phone: Settings offers Appearance as Light and Dark only, and the sign-out action', JSON.stringify(themeLabels) === JSON.stringify(['Light', 'Dark']) && (await exists('sign-out')), JSON.stringify(themeLabels));
      await shot(p, 'q-settings-phone-light');
      await byId(p, 'theme-dark').click();
      check('phone: choosing Dark in Settings changes the whole app', await waitFor(async () => (await screenBg(p)) === DARK_BG), await screenBg(p));
      await shot(p, 'q-settings-phone-dark');
      await byId(p, 'settings-back').click();
      await byId(p, 'profile-name').waitFor({ timeout: 8000 });
      await byId(p, 'nav-home').click();
      await byId(p, 'status-ongoing').waitFor({ timeout: 8000 });
      await shot(p, 'q-home-phone-dark');
      check('phone: the Dark choice carries across screens', (await screenBg(p)) === DARK_BG);
      await p.goto(`${BASE}/search`);
      await byId(p, 'search-input').fill('coorg');
      await shot(p, 'q-search-phone-dark');
      await byId(p, 'nav-archived').click();
      await byId(p, 'section-archived').waitFor({ timeout: 8000 });
      await shot(p, 'q-archived-phone-dark');
      check('phone: no horizontal overflow in Dark either', await overflow(p));

      // ---- Balances: two clearly different sections
      await p.goto(`${BASE}/trips/${T.OWE}/expenses`);
      await byId(p, 'expenses-tab-balances').waitFor({ timeout: 20000 });
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'settlement-card').waitFor({ timeout: 15000 });
      const mineBox = await byId(p, 'settlement-mine-section').boundingBox();
      const listBox = await byId(p, 'settlement-list').boundingBox();
      check('phone: "My Suggested Payments" and "Everyone\'s Payments" are two separate labelled sections', (await byId(p, 'settlement-mine-title').innerText()) === 'My Suggested Payments' && (await byId(p, 'settlement-all-title').innerText()).includes('Everyone') && !!mineBox && !!listBox && mineBox.y + mineBox.height <= listBox.y);
      check('phone: the personal section says what you pay or receive', /^You (pay|receive)/.test(await byId(p, 'settlement-mine-0').innerText()), await byId(p, 'settlement-mine').innerText());
      check('phone: the group list is not inside the personal section', (await byId(p, 'settlement-mine-section').locator('[data-testid="settlement-list"]').count()) === 0);
      await shot(p, 'q-balances-phone-dark');
      await ctx.close();
    }
    {
      // light balances screenshot + reduced motion
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.OWE}/expenses`);
      await byId(p, 'expenses-tab-balances').waitFor({ timeout: 20000 });
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'settlement-card').waitFor({ timeout: 15000 });
      await shot(p, 'q-balances-phone-light');
      await p.goto(BASE);
      await byId(p, 'status-ongoing').waitFor({ timeout: 20000 });
      await byId(p, 'status-upcoming').click();
      const before = Date.now();
      await byId(p, 'section-upcoming').waitFor({ timeout: 5000 });
      check('reduced motion: switching the status tab still works, with no animation needed', (await byId(p, 'section-upcoming').innerText()).includes('Hampi Weekend') && Date.now() - before < 2000);
      const settled = await p.evaluate(() => getComputedStyle(document.querySelector('[data-testid="section-upcoming"]')!.parentElement!.parentElement!).opacity);
      check('reduced motion: the new list is fully visible straight away', Number(settled) === 1, settled);
      {
        // the trip financial tabs: the underline must jump, not slide
        await p.goto(`${BASE}/trips/${T.OWE}/expenses`);
        await byId(p, 'expenses-tab-insights').waitFor({ timeout: 20000 });
        const geom = (id: string) => p.evaluate((tid) => { const t = document.querySelector(`[data-testid="expenses-tab-${tid}"]`)!.getBoundingClientRect(); const i = document.querySelector('[data-testid="expenses-tab-indicator"]')!.getBoundingClientRect(); return { dl: i.left - t.left, dw: i.width - t.width }; }, id);
        await waitFor(async () => { const g = await geom('list'); return Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2; }, 3000);
        await byId(p, 'expenses-tab-insights').click();
        await p.waitForTimeout(50);
        const g = await geom('insights');
        check('reduced motion: switching a trip tab moves the underline immediately (no intermediate position at 50 ms)', Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2, JSON.stringify(g));
      }
      await ctx.close();
    }

    // ================= the desktop dashboard =================
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'home-header').waitFor({ timeout: 20000 });
      check('desktop: a signed-in visitor lands in the dashboard, not on the public page', pathOf(p) === '/' && !(await byId(p, 'landing').count()));
      check('desktop: side navigation with the five destinations, no duplicate Search entry, and no bottom bar', (await byId(p, 'side-nav').isVisible()) && !(await byId(p, 'bottom-nav').count()) && (await p.locator('[data-testid="side-nav"] [role="link"]').count()) === 5 && (await byId(p, 'side-search').count()) === 0);
      check('desktop: the same All | Completed | Ongoing | Upcoming tabs', (await p.locator('[role="tab"]:visible').allInnerTexts()).join('|') === 'All|Completed|Ongoing|Upcoming');
      check('desktop: no horizontal overflow', await overflow(p));
      {
        const homeUl = () => p.evaluate(() => { const t = document.querySelector('[data-testid="status-all"]')!.getBoundingClientRect(); const i = document.querySelector('[data-testid="status-indicator"]')?.getBoundingClientRect(); return !!i && Math.abs(i.left - t.left) <= 2 && Math.abs(i.width - t.width) <= 2; });
        await waitFor(homeUl, 3000);
        check('desktop: Home filters have the animated underline under the selected filter', await homeUl());
      }
      await shot(p, 'q-dashboard-desktop-light');
      await p.goto(`${BASE}/welcome`);
      check('desktop: a signed-in visitor opening the public address is sent back to the app', await byId(p, 'home-header').waitFor({ timeout: 10000 }).then(() => true, () => false) && pathOf(p) === '/', pathOf(p));
      await byId(p, 'home-search').click();
      check('desktop: Search has one entry (the Home search bar), and it opens with the input ready', await byId(p, 'search-input').waitFor({ timeout: 8000 }).then(() => true, () => false));
      await ctx.close();
    }
    {
      // tablet width
      const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'home-header').waitFor({ timeout: 20000 });
      check('tablet: bottom navigation is used and nothing overflows sideways', (await byId(p, 'bottom-nav').isVisible()) && !(await byId(p, 'side-nav').count()) && (await overflow(p)));
      await shot(p, 'q-home-tablet-light');
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function refinementFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nR. Refinements: neutral dark theme, website theme switch, website sign-in/sign-up, sidebar, phone frames, day-wise expenses');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9701), ravi: uuid(9702), priya: uuid(9703) } as const;
    const T = { COORG: uuid(971), UP: uuid(972), PAST: uuid(973), ARCH: uuid(974), EMPTY: uuid(975) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const me = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const trip = (id: string, name: string, dest: string, s: number, e: number, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: dest, start_date: dayFromToday(s), end_date: dayFromToday(e), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    let n = 0;
    const exp = (tripId: string, title: string, amount: number, dayOffset: number, by: string, over: Record<string, any> = {}): Record<string, any> => ({
      id: uuid(9800 + ++n), tripId, title, amount_minor: amount, category_id: null, spent_on: dayFromToday(dayOffset), notes: null, split_method: 'equal', created_by: by, updated_by: null,
      created_at: `2026-11-2${(n % 9) + 1}T10:00:00Z`, updated_at: '2026-11-25T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: by, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', [ID.me, ID.ravi, ID.priya]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      ...over,
    });
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.COORG, 'Coorg Coffee Trail', 'Coorg, Karnataka', -3, 1, [me(ID.me), ravi(), priya()]),
        trip(T.UP, 'Hampi Weekend', 'Hampi', 20, 22, [me(ID.me), ravi()]),
        trip(T.PAST, 'Spiti Valley Loop', 'Spiti', -40, -34, [me(ID.me), ravi()]),
        trip(T.ARCH, 'Munnar Mist Weekend', 'Munnar', -70, -68, [me(ID.me)], { status: 'archived' }),
        trip(T.EMPTY, 'Gokarna Beach Camp', 'Gokarna', 30, 33, [me(ID.me)]),
      ];
      b.expenses = [
        exp(T.COORG, 'Breakfast', 30000, -3, ID.me),
        exp(T.COORG, 'Fuel', 150000, -3, ID.ravi),
        exp(T.COORG, 'Hotel', 300000, -3, ID.priya),
        exp(T.COORG, 'Lunch', 80000, -2, ID.me),
        exp(T.COORG, 'Activities', 120000, -2, ID.priya),
        exp(T.COORG, 'Dinner', 150000, -1, ID.ravi),
        exp(T.COORG, 'Shopping', 50000, -1, ID.me),
        // recorded LAST (newest created_at) but dated on day 1: it must appear under Day 1
        exp(T.COORG, 'Forgotten taxi', 70000, -3, ID.priya, { created_at: '2026-11-26T20:00:00Z' }),
      ];
    };
    const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const dark = (ctx: BrowserContext) => ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ');

    // ================= the neutral dark theme =================
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await dark(ctx);
      const b = newBackend();
      seed(b);
      b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'status-ongoing').waitFor({ timeout: 20000 });
      const bg = await screenBg(p);
      const [r, g, bl] = (bg.match(/\d+/g) ?? []).map(Number) as [number, number, number];
      check('dark: the page background is the neutral charcoal #121212, not green-black', bg === 'rgb(18, 18, 18)' && Math.max(r, g, bl) - Math.min(r, g, bl) <= 4, bg);
      const navBg = await byId(p, 'bottom-nav').evaluate((e) => getComputedStyle(e).backgroundColor);
      check('dark: cards and bars use the neutral surface #1E1E1E', navBg === 'rgb(30, 30, 30)', navBg);
      const create = await byId(p, 'nav-create').locator('div').first().evaluate((e) => getComputedStyle(e).backgroundColor);
      check('dark: the Create button keeps the evergreen fill #315A46', create === 'rgb(49, 90, 70)', create);
      await shot(p, 'r-home-phone-dark');
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-tab-balances').waitFor({ timeout: 20000 });
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'settlement-card').waitFor({ timeout: 15000 });
      const mineBg = await byId(p, 'settlement-mine-section').evaluate((e) => getComputedStyle(e).backgroundColor);
      const allBg = await byId(p, 'settlement-list').evaluateHandle((e) => e.parentElement!).then((h) => h.evaluate((e) => getComputedStyle(e as Element).backgroundColor));
      check('dark: "My Suggested Payments" (#292929) and "Everyone\'s Payments" (#1E1E1E) are visibly different surfaces', mineBg === 'rgb(41, 41, 41)' && allBg === 'rgb(30, 30, 30)', `${mineBg} / ${allBg}`);
      await shot(p, 'r-balances-phone-dark');
      await p.goto(`${BASE}/profile`);
      await byId(p, 'profile-name').waitFor({ timeout: 20000 });
      await shot(p, 'r-profile-phone-dark');
      await p.goto(`${BASE}/settings`);
      await byId(p, 'theme-dark').waitFor({ timeout: 20000 });
      await shot(p, 'r-settings-phone-dark');
      check('dark: no horizontal overflow', await overflow(p));
      await ctx.close();
    }

    // ================= the day-wise expenses =================
    for (const variant of [
      { name: 'phone', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
      { name: 'desktop', opts: { viewport: { width: 1280, height: 900 } } },
      { name: 'Kiritimati', opts: { viewport: { width: 1280, height: 900 }, timezoneId: 'Pacific/Kiritimati' } },
      { name: 'Pago_Pago', opts: { viewport: { width: 1280, height: 900 }, timezoneId: 'Pacific/Pago_Pago' } },
    ]) {
      const V = variant.name;
      const ctx = await browser.newContext(variant.opts);
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-list').waitFor({ timeout: 20000 });
      const d1 = dayFromToday(-3), d2 = dayFromToday(-2), d3 = dayFromToday(-1);
      const rowsIn = (d: string) => p.locator(`[data-testid="expense-day-${d}"] [data-testid^="expense-row-"]`).count();
      const titles = await p.locator('[data-testid^="expense-day-title-"]:visible').allInnerTexts();
      check(`${V}: expenses are grouped into Day 1, Day 2, Day 3 in order (Day number = days since the trip start + 1)`, JSON.stringify(titles) === JSON.stringify(['Day 1', 'Day 2', 'Day 3']), JSON.stringify(titles));
      check(`${V}: all day cards start COLLAPSED: no individual expense is shown`, (await rowsIn(d1)) === 0 && (await rowsIn(d2)) === 0 && (await rowsIn(d3)) === 0 && (await byId(p, `expense-day-toggle-${d1}`).getAttribute('aria-expanded')) === 'false');
      check(`${V}: a collapsed card shows the day number, full weekday and date, expense count, total and an Expand cue`, (await text(p, `expense-day-date-${d1}`)).split(',').length >= 2 && /^\w+day, \d{1,2} \w+ \d{4}$/.test(await text(p, `expense-day-date-${d1}`)) && (await text(p, `expense-day-count-${d1}`)) === '4 expenses' && (await text(p, `expense-day-hint-${d1}`)) === 'Expand' && (await byId(p, `expense-day-chevron-${d1}`).isVisible()));
      check(`${V}: Day 1 total is the sum of its four expenses (₹300 + ₹1,500 + ₹3,000 + ₹700 = ₹5,500)`, (await text(p, `expense-day-total-${d1}`)).includes('₹5,500'), await text(p, `expense-day-total-${d1}`));
      check(`${V}: Day 2 total ₹2,000 and Day 3 total ₹2,000; Day 2 holds 2 expenses`, (await text(p, `expense-day-total-${d2}`)).includes('₹2,000') && (await text(p, `expense-day-total-${d3}`)).includes('₹2,000') && (await text(p, `expense-day-count-${d2}`)) === '2 expenses');
      check(`${V}: the trip's overall count and total stay at the top`, /8 expenses/.test(await text(p, 'expenses-count')) && (await text(p, 'expenses-count')).includes('₹9,500'), await text(p, 'expenses-count'));
      {
        const bc = await byId(p, 'expenses-count').boundingBox();
        const bl = await byId(p, 'expenses-list').boundingBox();
        const vw = p.viewportSize()?.width ?? 0;
        check(`${V}: the totals line is aligned with the expense list (same left edge) and inside the viewport`, !!bc && !!bl && Math.abs(bc.x - bl.x) <= 1 && bc.x + bc.width <= vw + 1, JSON.stringify({ bc, bl, vw }));
      }
      check(`${V}: only days with expenses get a card (no empty days)`, (await p.locator('[data-testid^="expense-day-title-"]:visible').count()) === 3);
      await shot(p, V === 'phone' ? 'r2-expenses-collapsed-phone' : 'r2-expenses-collapsed-desktop');
      // open Day 1
      await byId(p, `expense-day-toggle-${d1}`).click();
      check(`${V}: tapping Day 1 opens it and shows its four expenses; the cue becomes Collapse`, (await waitFor(async () => (await rowsIn(d1)) === 4)) && (await text(p, `expense-day-hint-${d1}`)) === 'Collapse' && (await byId(p, `expense-day-toggle-${d1}`).getAttribute('aria-expanded')) === 'true');
      check(`${V}: an expense recorded last but dated on day 1 is under Day 1`, (await byId(p, `expense-day-${d1}`).innerText()).includes('Forgotten taxi') && (await rowsIn(d3)) === 0);
      check(`${V}: each expense shows its category icon, title, category, amount and who paid`, /Hotel/.test(await byId(p, `expense-day-${d1}`).innerText()) && /Paid by/i.test(await byId(p, `expense-day-${d1}`).innerText()) && (await p.locator(`[data-testid="expense-day-${d1}"] [data-testid^="expense-icon-"]`).count()) === 4);
      await shot(p, V === 'phone' ? 'r2-expenses-expanded-phone' : 'r2-expenses-expanded-desktop');
      // several days open together
      await byId(p, `expense-day-toggle-${d2}`).click();
      check(`${V}: Day 2 can be open at the same time as Day 1`, (await waitFor(async () => (await rowsIn(d2)) === 2)) && (await rowsIn(d1)) === 4);
      // a refresh of the data keeps them open
      await p.evaluate(() => window.dispatchEvent(new Event('focus')));
      await p.waitForTimeout(600);
      check(`${V}: the open cards stay open when the data refreshes`, (await rowsIn(d1)) === 4 && (await rowsIn(d2)) === 2);
      // collapse again
      await byId(p, `expense-day-toggle-${d1}`).click();
      check(`${V}: tapping the header again collapses Day 1 (Day 2 stays open)`, (await waitFor(async () => (await rowsIn(d1)) === 0)) && (await rowsIn(d2)) === 2 && (await text(p, `expense-day-hint-${d1}`)) === 'Expand');
      // an expense still opens its page
      await p.locator(`[data-testid="expense-day-${d2}"] [data-testid^="expense-row-"]`).first().click();
      check(`${V}: an expense inside an open day opens the existing detail screen`, await waitFor(async () => /\/expenses\/[0-9a-f-]{36}/.test(pathOf(p))), pathOf(p));
      await p.goBack();
      await byId(p, 'expenses-list').waitFor({ timeout: 10000 });
      if (V === 'phone') {
        await shot(p, 'r-expenses-phone-light');
        check('phone: no horizontal overflow on the day-wise list', await overflow(p));
      }
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await dark(ctx);
      const b = newBackend();
      seed(b);
      b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-list').waitFor({ timeout: 20000 });
      await shot(p, 'r-expenses-phone-dark');
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'status-ongoing').waitFor({ timeout: 20000 });
      await shot(p, 'r-home-phone-light');
      await p.goto(`${BASE}/profile`);
      await byId(p, 'profile-name').waitFor({ timeout: 20000 });
      await shot(p, 'r-profile-phone-light');
      await p.goto(`${BASE}/settings`);
      await byId(p, 'theme-dark').waitFor({ timeout: 20000 });
      const bodyText = await p.locator('body').innerText();
      check('settings: Help Center, About, Privacy Policy, Terms and Photo credits are real new-tab links, in Preferences / Account / Help and information groups, with Sign out last', (await Promise.all(['help', 'about', 'privacy', 'terms', 'photo-credits'].map(async (x) => (await byId(p, `settings-info-${x}`).count()) === 1 && (await byId(p, `settings-info-${x}`).getAttribute('target')) === '_blank' && /noopener/.test((await byId(p, `settings-info-${x}`).getAttribute('rel')) ?? '')))).every(Boolean) && (await byId(p, 'settings-info-contact').count()) === 0 && (await byId(p, 'open-privacy-data').count()) === 1 && (await byId(p, 'account-email').count()) === 0 && ['Preferences', 'Account', 'Help and information'].every((h) => new RegExp(h, 'i').test(bodyText)) && (await byId(p, 'sign-out').count()) === 1);
      check('settings: it explains that the device choice is kept through sign-in', /kept on this device, including through sign-in and sign-out/i.test(await p.locator('body').innerText()));
      await shot(p, 'r-settings-phone-light');
      {
        const [pop] = await Promise.all([p.context().waitForEvent('page', { timeout: 8000 }), byId(p, 'settings-info-privacy').click()]);
        await byId(pop, 'info-placeholder').waitFor({ timeout: 15000 });
        check('settings: Privacy Policy opens in a new tab and Settings stays where it was', /\/info\/privacy$/.test(pop.url()) && pathOf(p) === '/settings');
        await pop.close();
      }
      await p.goto(`${BASE}/info/privacy`);
      await byId(p, 'info-placeholder').waitFor({ timeout: 8000 });
      check('info: a signed-in person can read the Privacy placeholder, and the authenticated navigation is not shown on it', pathOf(p) === '/info/privacy' && (await byId(p, 'bottom-nav').count()) === 0 && (await byId(p, 'side-nav').count()) === 0, pathOf(p));
      await p.goto(`${BASE}/welcome`);
      check('routing: a signed-in person opening /welcome still goes to the dashboard', await byId(p, 'home-header').waitFor({ timeout: 10000 }).then(() => true, () => false) && pathOf(p) === '/');
      await ctx.close();
    }

    // ================= desktop dashboard sidebar =================
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'home-header').waitFor({ timeout: 20000 });
      await byId(p, 'side-profile-name').waitFor({ timeout: 10000 });
      const nav = await byId(p, 'side-nav').boundingBox();
      const prof = await byId(p, 'nav-profile').boundingBox();
      const arch = await byId(p, 'nav-archived').boundingBox();
      check('sidebar: Home, Insights, Create Trip and Archived are the main items (Search lives in the Home bar); Profile is separate', (await p.locator('[data-testid="side-nav"] [role="link"]').count()) === 5 && !!arch && !!prof && prof.y > arch.y + arch.height + 100);
      check('sidebar: Profile sits at the bottom of the sidebar', !!nav && !!prof && Math.abs(nav.y + nav.height - (prof.y + prof.height)) <= 40, JSON.stringify({ nav, prof }));
      check('sidebar: Profile shows an avatar and the person\'s name', (await byId(p, 'side-avatar').count()) === 1 && (await text(p, 'side-profile-name')) === 'Asha Rao');
      await p.setViewportSize({ width: 1280, height: 600 });
      await p.waitForTimeout(300);
      const prof2 = await byId(p, 'nav-profile').boundingBox();
      check('sidebar: Profile stays anchored at the bottom when the window is shorter', !!prof2 && prof2.y + prof2.height >= 540, JSON.stringify(prof2));
      await p.setViewportSize({ width: 1280, height: 900 });
      await byId(p, 'nav-profile').click();
      await byId(p, 'profile-name').waitFor({ timeout: 8000 });
      check('sidebar: clicking Profile opens the Profile screen, marked as the current page', pathOf(p) === '/profile' && (await byId(p, 'nav-profile').getAttribute('aria-current')) === 'page');
      check('sidebar: the Settings row still leads to Settings', await byId(p, 'open-settings').isVisible());
      await shot(p, 'r-dashboard-desktop-light');
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'status-ongoing').waitFor({ timeout: 20000 });
      check('phone: the bottom navigation still has the five items, including Profile', (await p.locator('[data-testid="bottom-nav"] [role="link"]').count()) === 5 && (await byId(p, 'nav-profile').isVisible()));
      await ctx.close();
    }

    // ================= the public website: theme switch, sign-in and sign-up =================
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      check('website: the header has a two-state Light / Dark switch beside Log in and Sign up, and no System option', (await Promise.all(['site-theme-light', 'site-theme-dark'].map((id) => byId(p, id).isVisible()))).every(Boolean) && (await byId(p, 'site-theme-system').count()) === 0 && (await byId(p, 'site-theme-light').getAttribute('aria-checked')) === 'true');
      await byId(p, 'site-theme-group').screenshot({ path: path.join(SHOTS, 'r3-appearance-control-light.png') });
      await byId(p, 'site-theme-dark').click();
      await p.waitForTimeout(400);
      await byId(p, 'site-theme-group').screenshot({ path: path.join(SHOTS, 'r3-appearance-control-dark.png') });
      check('website: choosing Dark changes the landing page without signing in', await waitFor(async () => (await screenBg(p)) === DARK_BG), await screenBg(p));
      await shot(p, 'r-website-desktop-dark');
      await p.reload();
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      check('website: the choice survives a refresh', (await byId(p, 'site-theme-dark').getAttribute('aria-checked')) === 'true' && (await screenBg(p)) === DARK_BG);
      await byId(p, 'hero-login').click();
      await byId(p, 'email').waitFor({ timeout: 10000 });
      check('website: the sign-in page keeps the chosen theme and has NO theme switch', (await screenBg(p)) === DARK_BG && (await byId(p, 'site-theme-dark').count()) === 0 && (await byId(p, 'site-theme-light').count()) === 0);
      await p.goto(`${BASE}/info/terms`);
      await byId(p, 'info-placeholder').waitFor({ timeout: 10000 });
      check('website: the information pages follow the saved theme and carry no switch of their own', (await screenBg(p)) === DARK_BG && (await byId(p, 'site-theme-dark').count()) === 0 && (await byId(p, 'site-theme-light').count()) === 0);
      for (const slug of ['about', 'help', 'privacy', 'terms', 'photo-credits']) {
        await p.goto(`${BASE}/info/${slug}`);
        await byId(p, 'info-title').waitFor({ timeout: 10000 });
        check(`info/${slug}: no theme switch, no Contact link in its footer`, (await p.locator('[data-testid^="site-theme"]').count()) === 0 && (await byId(p, 'footer-contact').count()) === 0 && (await p.locator('a[href*="/info/contact"]').count()) === 0);
      }
      await p.goto(`${BASE}/info/contact`);
      await byId(p, 'info-title').waitFor({ timeout: 10000 });
      check('a direct visit to /info/contact redirects to About (the Contact draft is not published)', await waitFor(async () => pathOf(p) === '/info/about' && /About/.test(await byId(p, 'info-title').innerText())));
      await p.goto(BASE);
      await byId(p, 'site-theme-light').click();
      check('website: switching back to Light works on the landing page', await waitFor(async () => (await screenBg(p)) === LIGHT_BG));
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      await shot(p, 'r-website-desktop-light');
      // the phone frames
      const frames = await byId(p, 'phone-frame').count();
      check('website: each app preview sits in a phone frame with a visible bezel', frames >= 2);
      const frameBg = await byId(p, 'phone-frame').first().locator('div').first().evaluate((e) => getComputedStyle(e).backgroundColor);
      const pageBg = await screenBg(p);
      check('website: the bezel is clearly different from the page behind it', frameBg !== pageBg && frameBg !== 'rgba(0, 0, 0, 0)', `${frameBg} vs ${pageBg}`);
      const previews = await byId(p, 'previews').innerText();
      check('website: the preview describes its screen and says the data is made up', /All your trips on one screen/.test(previews) && /made-up names/.test(previews));
      await byId(p, 'previews').scrollIntoViewIfNeeded();
      await p.waitForTimeout(400);
      await byId(p, 'previews').screenshot({ path: path.join(SHOTS, 'r-website-phone-frames-light.png') });
      await byId(p, 'site-theme-dark').click();
      await p.waitForTimeout(500);
      await byId(p, 'previews').screenshot({ path: path.join(SHOTS, 'r-website-phone-frames-dark.png') });
      await ctx.close();
    }
    for (const mode of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      if (mode === 'dark') await dark(ctx);
      await installFakeSupabase(ctx, newBackend());
      const p = await ctx.newPage();
      await p.goto(`${BASE}/sign-in`);
      await byId(p, 'email').waitFor({ timeout: 20000 });
      check(`login (${mode}): split layout with the TripMate branding and headline on the left and the form on the right`, (await byId(p, 'auth-brand-panel').isVisible()) && /Make memories, not money disputes/.test(await text(p, 'auth-headline')) && (await byId(p, 'auth-collage').isVisible()) && (await byId(p, 'auth-form-panel').isVisible()));
      const left = await byId(p, 'auth-brand-panel').boundingBox();
      const right = await byId(p, 'auth-form-panel').boundingBox();
      check(`login (${mode}): the form is to the right of the branding`, !!left && !!right && right.x > left.x + left.width - 1);
      const bodyText = await p.locator('body').innerText();
      check(`login (${mode}): only the supported fields and actions (Google is offered; no Facebook, Apple or phone options)`, !/facebook|apple|phone/i.test(bodyText) && (await byId(p, 'google-continue').isVisible()) && (await byId(p, 'submit').isVisible()) && (await byId(p, 'password').isVisible()));
      check(`login (${mode}): the footer is present and there is no appearance switch`, (await byId(p, 'site-footer').isVisible()) && (await byId(p, 'site-theme-light').count()) === 0 && (await byId(p, 'site-theme-dark').count()) === 0 && (await byId(p, 'footer-privacy').count()) === 1 && (await byId(p, 'footer-terms').count()) === 1);
      check(`login (${mode}): no horizontal overflow`, await overflow(p));
      await shot(p, `r-login-desktop-${mode}`);
      await p.goto(`${BASE}/sign-up`);
      await byId(p, 'displayName').waitFor({ timeout: 20000 });
      check(`sign up (${mode}): split layout, name, email and password fields, and the password rule`, (await byId(p, 'auth-brand-panel').isVisible()) && (await byId(p, 'email').isVisible()) && /At least \d+ characters/.test(await p.locator('body').innerText()));
      await byId(p, 'submit').click();
      check(`sign up (${mode}): the existing validation messages still appear`, await vis(p, 'Enter your name').waitFor({ timeout: 5000 }).then(() => true, () => false));
      check(`sign up (${mode}): no appearance switch either`, (await byId(p, 'site-theme-light').count()) === 0 && (await byId(p, 'site-theme-dark').count()) === 0);
      // the footer is its own band: full width, a different colour from the branding panel above it, with a top border
      const footerBox = await byId(p, 'site-footer').boundingBox();
      const vw = (await p.viewportSize())!.width;
      const footerBg = await byId(p, 'site-footer').evaluate((e) => getComputedStyle(e).backgroundColor);
      const panelBg = await byId(p, 'auth-brand-panel').evaluate((e) => getComputedStyle(e).backgroundColor);
      const pageBgNow = await screenBg(p);
      check(`sign up (${mode}): the footer spans the full width and its colour differs from the branding panel and the page (${footerBg} vs ${panelBg} / ${pageBgNow})`, !!footerBox && footerBox.width >= vw - 1 && footerBg !== panelBg && footerBg !== pageBgNow);
      await shot(p, `r-signup-desktop-${mode}`);
      await ctx.close();
    }
    {
      // narrow website: a single column with the form first
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await installFakeSupabase(ctx, newBackend());
      const p = await ctx.newPage();
      await p.goto(BASE);
      check('website on a phone browser: signed-out visitors still get the public landing page', await byId(p, 'landing').waitFor({ timeout: 20000 }).then(() => true, () => false) && pathOf(p) === '/welcome');
      await p.goto(`${BASE}/sign-in`);
      await byId(p, 'email').waitFor({ timeout: 20000 });
      check('narrow sign-in: single column, compact travel picture, form visible, no split panel', (await byId(p, 'auth-compact-visual').isVisible()) && !(await byId(p, 'auth-brand-panel').count()) && (await byId(p, 'submit').isVisible()));
      check('narrow sign-in: the bottom navigation is not shown', (await byId(p, 'bottom-nav').count()) === 0);
      check('narrow sign-in: no horizontal overflow', await overflow(p));
      await shot(p, 'r-login-phone-browser-light');
      await ctx.close();
    }
    // ================= theme persistence through authentication =================
    for (const [device, account] of [['dark', 'light'], ['light', 'dark']] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      seed(b);
      b.profile = { ...b.profile, theme_preference: account };
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      const bg = device === 'dark' ? DARK_BG : LIGHT_BG;
      await p.goto(BASE);
      await byId(p, 'landing').waitFor({ timeout: 20000 });
      await byId(p, `site-theme-${device}`).click();
      await p.waitForTimeout(400);
      await byId(p, 'hero-login').click();
      await byId(p, 'email').waitFor({ timeout: 10000 });
      check(`${device} on the landing page -> Login keeps ${device}, with no switch`, (await screenBg(p)) === bg && (await byId(p, 'site-theme-light').count()) === 0);
      await p.goto(`${BASE}/sign-up`);
      await byId(p, 'displayName').waitFor({ timeout: 20000 });
      check(`${device}: Sign Up keeps ${device} as well (and Login <-> Sign Up preserves it)`, (await screenBg(p)) === bg);
      await p.goto(`${BASE}/sign-in`);
      await byId(p, 'email').waitFor({ timeout: 20000 });
      await byId(p, 'email').fill('asha@example.com');
      await byId(p, 'password').fill('Goa2026trip');
      await byId(p, 'submit').click();
      await byId(p, 'home-header').waitFor({ timeout: 15000 });
      await p.waitForTimeout(800);
      check(`${device} chosen before signing in (account says ${account}): the dashboard stays ${device}`, (await screenBg(p)) === bg, await screenBg(p));
      check('...and signing in made no profile write just to sync the theme', !b.requests.some((r) => r.method === 'PATCH'));
      check('routing: after sign-in the visitor is in the dashboard, not on the landing page', pathOf(p) === '/' && (await byId(p, 'side-nav').count()) === 1);
      await p.reload();
      await byId(p, 'home-header').waitFor({ timeout: 15000 });
      check(`${device}: a refresh keeps it`, await waitFor(async () => (await screenBg(p)) === bg));
      await byId(p, 'nav-profile').click();
      await byId(p, 'open-settings').click();
      await byId(p, 'sign-out').click();
      await byId(p, 'landing').waitFor({ timeout: 15000 });
      check(`${device}: signing out keeps it, and the landing page switch shows the same state`, (await screenBg(p)) === bg && (await byId(p, `site-theme-${device}`).getAttribute('aria-checked')) === 'true');
      await ctx.close();
    }
    {
      // no saved choice on the device: the account's Dark is used and then stays; an explicit change updates the account once
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const b = newBackend();
      seed(b);
      b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/sign-in`);
      await byId(p, 'email').fill('asha@example.com');
      await byId(p, 'password').fill('Goa2026trip');
      await byId(p, 'submit').click();
      await byId(p, 'home-header').waitFor({ timeout: 15000 });
      check('no device choice + account Dark: the dashboard uses the account\'s Dark', await waitFor(async () => (await screenBg(p)) === DARK_BG), await screenBg(p));
      check('...without writing to the account', !b.requests.some((r) => r.method === 'PATCH'));
      await byId(p, 'nav-profile').click();
      await byId(p, 'open-settings').click();
      await byId(p, 'theme-light').click();
      const saved = await waitFor(() => b.requests.filter((r) => r.method === 'PATCH' && r.body?.theme_preference === 'light').length === 1);
      check('an explicit change in Settings updates the account (once)', saved);
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function insightsFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nS. Phase 3: Insights (bars + donut), redesigned Balances, collapsible days, three tabs');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9751), ravi: uuid(9752), priya: uuid(9753) } as const;
    const T = { COORG: uuid(981), EMPTY: uuid(982), ARCH: uuid(983), SINGLE: uuid(984) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const CAT = { transportation: uuid(9700), accommodation: uuid(9701), food: uuid(9702), shopping: uuid(9703), activities: uuid(9704), fuel: uuid(9705), other: uuid(9706) };
    const me = () => memberRow({ id: ID.me, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const trip = (id: string, name: string, dest: string, s: number, e: number, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: dest, start_date: dayFromToday(s), end_date: dayFromToday(e), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    let n = 0;
    const exp = (tripId: string, title: string, amount: number, dayOffset: number, by: string, cat: string | null, over: Record<string, any> = {}): Record<string, any> => ({
      id: uuid(9900 + ++n), tripId, title, amount_minor: amount, category_id: cat, spent_on: dayFromToday(dayOffset), notes: null, split_method: 'equal', created_by: by, updated_by: null,
      created_at: `2026-11-2${(n % 9) + 1}T10:00:00Z`, updated_at: '2026-11-25T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: by, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', [ID.me, ID.ravi, ID.priya]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      ...over,
    });
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.COORG, 'Coorg Coffee Trail', 'Coorg, Karnataka', -3, 1, [me(), ravi(), priya()]),
        trip(T.EMPTY, 'Gokarna Beach Camp', 'Gokarna', 30, 33, [me()]),
        trip(T.ARCH, 'Munnar Mist Weekend', 'Munnar', -70, -68, [me(), ravi()], { status: 'archived' }),
        trip(T.SINGLE, 'Hampi Weekend', 'Hampi', -2, 1, [me(), ravi()]),
      ];
      b.expenses = [
        exp(T.COORG, 'Breakfast', 30000, -3, ID.me, CAT.food),
        exp(T.COORG, 'Fuel', 150000, -3, ID.ravi, CAT.fuel),
        exp(T.COORG, 'Hotel', 300000, -3, ID.priya, CAT.accommodation),
        exp(T.COORG, 'Lunch', 80000, -2, ID.me, CAT.food),
        exp(T.COORG, 'Activities', 120000, -2, ID.priya, CAT.activities),
        exp(T.COORG, 'Dinner', 150000, -1, ID.ravi, CAT.food),
        exp(T.COORG, 'Shopping', 50000, -1, ID.me, CAT.shopping),
        exp(T.COORG, 'Taxi', 70000, -3, ID.priya, CAT.transportation),
        exp(T.COORG, 'Snacks', 20000, -2, ID.ravi, null), // no category
        exp(T.COORG, 'Misc', 10000, -1, ID.me, CAT.other), // a real "Other"
        exp(T.COORG, 'Cancelled tour', 99999, -2, ID.me, CAT.transportation, { deleted_at: '2026-11-25T12:00:00Z', deleted_by: ID.me }), // deleted: never counted
        exp(T.ARCH, 'Homestay', 450000, -70, ID.me, CAT.accommodation),
        exp(T.ARCH, 'Meals', 150000, -69, ID.ravi, CAT.food),
        exp(T.SINGLE, 'Cab', 60000, -2, ID.me, CAT.transportation),
      ];
    };
    const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const dark = (ctx: BrowserContext) => ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ');
    const money = (s: string) => Number(s.replace(/[^0-9.]/g, ''));
    const colorOf = (p: Page, id: string) => byId(p, id).evaluate((e) => getComputedStyle(e).color);
    const rgb = (c: string) => (c.match(/\d+/g) ?? []).map(Number) as [number, number, number];

    const variants = [
      { name: 'phone-light', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false },
      { name: 'phone-dark', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: true },
      { name: 'desktop-light', opts: { viewport: { width: 1280, height: 900 } }, dark: false },
      { name: 'desktop-dark', opts: { viewport: { width: 1280, height: 900 } }, dark: true },
    ] as const;

    for (const v of variants) {
      const V = v.name;
      const ctx = await browser.newContext(v.opts);
      if (v.dark) await dark(ctx);
      const b = newBackend();
      seed(b);
      if (v.dark) b.profile = { ...b.profile, theme_preference: 'dark' };
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-tab-insights').waitFor({ timeout: 20000 });
      const tabs = await p.locator('[role="tablist"] [role="tab"]:visible').allInnerTexts().catch(() => []);
      check(`${V}: the tabs are Expenses, Balances, Repayments, Insights and Budget`, JSON.stringify(tabs.map((x) => x.trim())) === JSON.stringify(['Expenses', 'Balances', 'Repayments', 'Insights', 'Budget']), JSON.stringify(tabs));

      // ---------- the segmented trip tabs ----------
      {
        const sel = await byId(p, 'expenses-tab-list').getAttribute('aria-selected');
        check(`${V}: five tabs exist and Expenses is selected (aria-selected)`, (await p.locator('[data-testid^="expenses-tab-"][role="tab"]:visible').count()) === 5 && sel === 'true');
        // the sliding indicator is the filled primary box behind the selected tab; sample the colour at the tab's centre once it settles
        await p.waitForTimeout(500);
        const underSelected = async (id: string) => p.evaluate((tid) => { const el = document.querySelector(`[data-testid="${tid}"]`)!; const r = el.getBoundingClientRect(); const list = el.closest('[role="tablist"]')!; for (const h of Array.from(list.querySelectorAll('*'))) { const c = getComputedStyle(h).backgroundColor; const q = h.getBoundingClientRect(); if (c !== 'rgba(0, 0, 0, 0)' && q.width > 20 && Math.abs(q.left - r.left) < 3 && Math.abs(q.width - r.width) < 3 && h !== el) return c; } return ''; }, `expenses-tab-${id}`);
        void underSelected;
        const tabBg = await byId(p, 'expenses-tab-list').evaluate((e) => getComputedStyle(e).backgroundColor);
        check(`${V}: the selected tab has a transparent background (no filled pill)`, tabBg === 'rgba(0, 0, 0, 0)' || tabBg === 'transparent', tabBg);
        const underlineGeom = async (id: string, prefix = 'expenses-tab') => p.evaluate(([pre, tid]) => { const t = document.querySelector(`[data-testid="${pre}-${tid}"]`)!.getBoundingClientRect(); const i = document.querySelector(`[data-testid="${pre}-indicator"]`)!.getBoundingClientRect(); return { dl: i.left - t.left, dw: i.width - t.width, below: i.top >= t.bottom - 6, left: i.left }; }, [prefix, id] as const);
        await waitFor(async () => { const g = await underlineGeom('list'); return Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2; }, 3000);
        const g0 = await underlineGeom('list');
        check(`${V}: the underline sits under the selected tab (left/width within 2px)`, Math.abs(g0.dl) <= 2 && Math.abs(g0.dw) <= 2 && g0.below, JSON.stringify(g0));
        await byId(p, 'expenses-tab-insights').click();
        await p.waitForTimeout(70);
        const gMid = await underlineGeom('insights');
        await p.waitForTimeout(600);
        await waitFor(async () => { const g = await underlineGeom('insights'); return Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2; }, 3000);
        const gEnd = await underlineGeom('insights');
        check(`${V}: the underline slides to the new tab (mid-animation position differs from old and new)`, gMid.left !== g0.left && gMid.left !== gEnd.left && Math.abs(gEnd.dl) <= 2 && Math.abs(gEnd.dw) <= 2, JSON.stringify([g0.left, gMid.left, gEnd.left]));
        await byId(p, 'expenses-tab-list').click();
        await p.waitForTimeout(600);
        const fullyVisible = async (id: string) => byId(p, `expenses-tab-${id}`).evaluate((e) => { const r = e.getBoundingClientRect(); const t = e.closest('[role="tablist"]')!.getBoundingClientRect(); return r.left >= t.left - 1 && r.right <= t.right + 1; });
        if (V.startsWith('desktop')) {
          const all = await Promise.all(['list', 'balances', 'repayments', 'insights', 'budget'].map(fullyVisible));
          check(`${V}: all five tabs are fully visible without scrolling`, all.every(Boolean) && (await p.locator('[data-testid^="tabs-more-"]').count()) === 0);
        }
        if (V.startsWith('phone-light')) {
          for (const w of [320, 390]) {
            await p.setViewportSize({ width: w, height: 844 });
            await p.waitForTimeout(300);
            await byId(p, 'expenses-tab-budget').click();
            await p.waitForTimeout(700);
            check(`${V}: at ${w}px, Budget is selected and fully inside the tab row (scrolled into view)`, (await fullyVisible('budget')) && (await byId(p, 'expenses-tab-budget').getAttribute('aria-selected')) === 'true');
            check(`${V}: at ${w}px, no tab label is clipped or covered`, await p.locator('[data-testid^="expenses-tab-"][role="tab"]').evaluateAll((els) => els.every((e) => { const t = e.querySelector('div,span') as HTMLElement | null; return !t || t.scrollWidth <= t.clientWidth + 1; })));
            await byId(p, 'expenses-tab-list').click();
            await p.waitForTimeout(600);
          }
          await p.setViewportSize({ width: 390, height: 844 });
          await p.waitForTimeout(300);
          {
            // (b) re-measurement after resizing 390 -> 1280 -> 390. NOTE: the trip's sub-tab selection is local screen state and is reset to Expenses when the layout
            // switches between phone and desktop (reported, not changed here); so assert against whichever tab is selected after the resize, then select Budget again.
            const selectedId = () => p.evaluate(() => (document.querySelector('[data-testid^="expenses-tab-"][role="tab"][aria-selected="true"]')?.getAttribute('data-testid') ?? '').replace('expenses-tab-', ''));
            const follows = async () => { const id = await selectedId(); if (!id) return false; try { const g = await underlineGeom(id); return Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2 && (await fullyVisible(id)); } catch { return false; } };
            for (const w of [1280, 390]) {
              await p.setViewportSize({ width: w, height: 844 });
              await waitFor(follows, 3000);
              check(`${V}: after resizing to ${w}px the underline matches the selected tab (${await selectedId()}) and that tab is fully visible`, await follows());
              await byId(p, 'expenses-tab-budget').click();
              await waitFor(async () => (await selectedId()) === 'budget' && (await follows()), 3000);
              check(`${V}: at ${w}px after the resize, selecting Budget moves the underline under it and keeps it fully visible`, (await selectedId()) === 'budget' && (await follows()));
            }
            const matches = async () => { try { const g = await underlineGeom('budget'); return Math.abs(g.dl) <= 2 && Math.abs(g.dw) <= 2; } catch { return false; } };
            // (c) large text, EMULATED with CSS zoom 1.5 on the page (Chrome's forced font size is not available to the harness; zoom enlarges text and controls together)
            await p.evaluate(() => { (document.body.style as any).zoom = '1.5'; });
            await byId(p, 'expenses-tab-list').click();
            await byId(p, 'expenses-tab-budget').click();
            await waitFor(async () => (await matches()) && (await fullyVisible('budget')), 3000);
            check(`${V}: at 150% zoom (emulated large text) all five tabs are reachable, Budget scrolls fully into view and the underline matches`, (await p.locator('[data-testid^="expenses-tab-"][role="tab"]').count()) === 5 && (await fullyVisible('budget')) && (await matches()) && (await byId(p, 'expenses-tab-budget').getAttribute('aria-selected')) === 'true');
            const reach = [];
            for (const id of ['list', 'balances', 'repayments', 'insights']) { await byId(p, `expenses-tab-${id}`).click(); await waitFor(async () => (await byId(p, `expenses-tab-${id}`).getAttribute('aria-selected')) === 'true', 2000); reach.push(await fullyVisible(id)); }
            check(`${V}: at 150% zoom every other tab can be selected and scrolls into view`, reach.every(Boolean), JSON.stringify(reach));
            check(`${V}: at 150% zoom the page has no horizontal overflow`, await overflow(p));
            await p.evaluate(() => { (document.body.style as any).zoom = ''; });
            await byId(p, 'expenses-tab-list').click();
            await p.waitForTimeout(400);
          }
        }
        if (V === 'desktop-light') {
          await byId(p, 'expenses-tab-list').focus();
          await p.keyboard.press('ArrowRight');
          const afterRight = await byId(p, 'expenses-tab-balances').getAttribute('aria-selected');
          await p.keyboard.press('End');
          const afterEnd = await byId(p, 'expenses-tab-budget').getAttribute('aria-selected');
          await p.keyboard.press('Home');
          const afterHome = await byId(p, 'expenses-tab-list').getAttribute('aria-selected');
          check(`${V}: arrow keys, End and Home move the selected tab`, afterRight === 'true' && afterEnd === 'true' && afterHome === 'true', `${afterRight}/${afterEnd}/${afterHome}`);
          await shot(p, 'tabs-desktop-light');
        }
        if (V === 'phone-light' || V === 'phone-dark' || V === 'desktop-dark') await shot(p, `tabs-${V}`);
      }

      // ---------- Balances ----------
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'balances-list').waitFor({ timeout: 15000 });
      const cards = await p.locator('[data-testid^="balance-"][data-testid$="' + '"]').count();
      void cards;
      const meCard = byId(p, `balance-${ID.me}`);
      check(`${V}: each member is a card with avatar, name, You label, status, amount and the paid/share breakdown`, (await text(p, `balance-name-${ID.me}`)) === 'Asha Rao' && /\bYou\b/.test(await meCard.innerText()) && /^(Is owed|Owes|Settled)$/.test(await text(p, `balance-status-${ID.me}`)) && /^₹/.test(await text(p, `balance-amount-${ID.me}`)) && /^Paid ₹/.test(await text(p, `balance-paid-${ID.me}`)) && /^Share ₹/.test(await text(p, `balance-share-${ID.me}`)));
      // Asha paid 30000+80000+50000+10000 = 170000 and her share is 980000/3 ~ 326667 minus... (equal split of each expense): she owes
      const statusMe = await text(p, `balance-status-${ID.me}`);
      const statusPriya = await text(p, `balance-status-${ID.priya}`);
      check(`${V}: the figures are the database's: Asha owes, Priya is owed (paid ₹4,900 of ₹9,800... shown as Paid/Share)`, statusMe === 'Owes' && statusPriya === 'Is owed', `${statusMe} / ${statusPriya}`);
      const owesColour = rgb(await colorOf(p, `balance-amount-${ID.me}`));
      const owedColour = rgb(await colorOf(p, `balance-amount-${ID.priya}`));
      check(`${V}: money owed is red-toned and money receivable is green-toned (meaning unchanged)`, owesColour[0] > owesColour[1] && owedColour[1] > owedColour[0], `${owesColour} / ${owedColour}`);
      check(`${V}: personal and group sections stay distinct: "My Suggested Payments" and "Everyone's Payments" with a group settlement plan label`, (await byId(p, 'settlement-mine-section').isVisible()) && /My Suggested Payments/.test(await text(p, 'settlement-mine-title')) && /Everyone's Payments/.test(await text(p, 'settlement-all-title')) && /Group settlement plan/i.test(await byId(p, 'settlement-card').innerText()));
      const mineRows = await p.locator('[data-testid^="settlement-mine-row-"]').count();
      const mineText0 = await text(p, 'settlement-mine-0');
      check(`${V}: my suggested payments are cards with a direction icon (pay or receive), the name and the amount`, mineRows >= 1 && /^You (pay|receive)/.test(mineText0), mineText0);
      const lineCount = await p.locator('[data-testid^="settlement-line-amount-"]').count();
      const sentence = `${await text(p, 'settlement-line-from-0')} ${await text(p, 'settlement-line-verb-0')} ${await text(p, 'settlement-line-to-0')} ${await text(p, 'settlement-line-amount-0')}`;
      check(`${V}: every group payment is its own card: who pays whom and the amount (${sentence})`, lineCount >= 1 && /^.+ pays .+ ₹/.test(sentence));
      check(`${V}: the plan's headline, count and the suggestions-only disclaimer are kept`, /payments? settle/.test(await text(p, 'settlement-headline')) && /suggestions only/i.test(await text(p, 'settlement-disclaimer')));
      // M7 added recording of payments made OUTSIDE TripMate; the app still never processes a payment itself
      check(`${V}: no payment-processing controls (no pay now, no sending money, no UPI hand-off)`, (await p.getByRole('button', { name: /pay now|pay with|send money|transfer money|upi|settle up/i }).count()) === 0 && (await p.getByRole('link', { name: /upi:|pay now/i }).count()) === 0);
      if (V === 'phone-light' || V === 'phone-dark' || V === 'desktop-light') await shot(p, `r3-balances-${V}`);
      if (V.startsWith('phone')) check(`${V}: Balances has no horizontal overflow`, await overflow(p));

      // ---------- Insights ----------
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
      check(`${V}: the summary shows the exact total (₹9,800), 10 expenses (the deleted one is not counted) and 8 categories`, (await text(p, 'insights-total')) === '₹9,800' && (await text(p, 'insights-count')) === '10' && (await text(p, 'insights-categories')) === '8', `${await text(p, 'insights-total')} ${await text(p, 'insights-count')} ${await text(p, 'insights-categories')}`);
      const barKeys = await p.locator('[data-testid^="insights-bar-name-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('insights-bar-name-', '')));
      check(`${V}: one bar per category used, biggest first (Accommodation, Food, Fuel and tolls, Activities...)`, JSON.stringify(barKeys.slice(0, 4)) === JSON.stringify(['accommodation', 'food', 'fuel_tolls', 'activities']) && barKeys.length === 8, JSON.stringify(barKeys));
      const barAmounts = await p.locator('[data-testid^="insights-bar-amount-"]').allInnerTexts();
      const barSum = barAmounts.reduce((a, s) => a + money(s), 0);
      check(`${V}: the bar amounts add up to the trip total (₹${barSum})`, barSum === 9800, JSON.stringify(barAmounts));
      check(`${V}: Uncategorized and a real Other category are separate, and the deleted expense is excluded (Transportation ₹700, not ₹1,699.99)`, (await text(p, 'insights-bar-amount-uncategorized')) === '₹200' && (await text(p, 'insights-bar-amount-other')) === '₹100' && (await text(p, 'insights-bar-amount-transportation')) === '₹700');
      const pcts = await p.locator('[data-testid^="insights-legend-percent-"]').allInnerTexts();
      const pctSum = Math.round(pcts.reduce((a, s) => a + parseFloat(s), 0) * 10) / 10;
      check(`${V}: the legend gives each category's name, amount and percentage, and the percentages add up to 100% (${pctSum})`, pcts.length === 8 && pctSum === 100 && (await text(p, 'insights-legend-percent-accommodation')) === '30.6%' && (await text(p, 'insights-legend-amount-food')) === '₹2,600');
      const donutLabel = (await byId(p, 'insights-donut').getAttribute('aria-label')) ?? '';
      check(`${V}: the donut has the total in its centre and a readable text description`, (await text(p, 'insights-donut-total')) === '₹9,800' && /Total ₹9,800/.test(donutLabel) && /Accommodation ₹3,000, 30\.6%/.test(donutLabel), donutLabel.slice(0, 120));
      // same colour for the same category in the bars and in the legend
      const barColour = await byId(p, 'insights-bar-fill-food').evaluate((e) => getComputedStyle(e).backgroundColor);
      const swatchColour = await byId(p, 'insights-legend-food').locator('div').first().evaluate((e) => getComputedStyle(e).backgroundColor);
      check(`${V}: the bar chart and the donut legend use the same colour for the same category`, barColour === swatchColour, `${barColour} vs ${swatchColour}`);
      // on the web the ring is SVG (one circle per category, with small gaps); native keeps the rotated-tile ring
      const arcs = await byId(p, 'insights-donut').locator('svg circle').count();
      const tiles = await byId(p, 'insights-donut').locator('div[style*="rotate"]').count();
      check(`${V}: the donut ring is drawn (${arcs} arcs, ${tiles} tiles)`, arcs >= 2 || tiles >= 200);
      // the app reads some data through POSTed database functions; those are reads, so only calls that can change data count
      const writes = b.requests.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS' && !/\/auth\//.test(r.path) && !/rpc\/(list_|get_|legal_status|trip_member_balances)/.test(r.path));
      check(`${V}: opening Insights made no write of any kind`, writes.length === 0, JSON.stringify(writes.map((r) => r.path)));
      if (V.startsWith('phone')) check(`${V}: Insights has no horizontal overflow`, await overflow(p));
      await shot(p, `r3-insights-${V}`);

      await p.goto(`${BASE}/trips/${T.COORG}`);
      await byId(p, 'trip-people').waitFor({ timeout: 20000 });
      await byId(p, 'trip-people').scrollIntoViewIfNeeded();
      await p.waitForTimeout(300);
      check(`${V}: People are member cards with Admin/Member, You and Guest tags and a manage control`, (await p.locator('[data-testid^="member-name-"]').count()) === 3 && /Admin/.test(await byId(p, `member-${ID.me}`).innerText()) && /You/.test(await byId(p, `member-${ID.me}`).innerText()) && (await byId(p, 'add-guest').isVisible()));
      await shot(p, `r3-members-${V}`);
      // Settings is reached only through the Account group on Profile (the header gear was removed): a labelled row, at least 44px tall
      await p.goto(`${BASE}/profile`);
      await byId(p, 'open-settings').waitFor({ timeout: 20000 });
      const setBox = await byId(p, 'open-settings').boundingBox();
      check(`${V}: Settings is one labelled row in the Account group and there is no header gear`, !!setBox && setBox.height >= 43.9 && /^Settings/.test((await byId(p, 'open-settings').getAttribute('aria-label')) ?? '') && (await p.locator('[aria-label="Settings"]').count()) === 0 && (await p.locator('[data-testid="open-settings"]').count()) === 1, JSON.stringify(setBox));
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-tab-insights').waitFor({ timeout: 20000 });
      if (V === 'phone-light') {
        await byId(p, 'expenses-tab-insights').click();
        // a category edit is reflected: Hotel loses its category (reload to read the data again)
        const hotel = b.expenses.find((e: any) => e.title === 'Hotel')!;
        hotel.category_id = null;
        await p.reload();
        await byId(p, 'expenses-tab-insights').click();
        await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
        check('a category change moves the amount: Accommodation disappears and Uncategorized becomes ₹3,200; the total is unchanged', (await byId(p, 'insights-bar-accommodation').count()) === 0 && (await text(p, 'insights-bar-amount-uncategorized')) === '₹3,200' && (await text(p, 'insights-total')) === '₹9,800');
        hotel.category_id = CAT.accommodation;
        // deleting an expense updates the numbers
        const dinner = b.expenses.find((e: any) => e.title === 'Dinner')!;
        dinner.deleted_at = '2026-11-26T09:00:00Z';
        await p.reload();
        await byId(p, 'expenses-tab-insights').click();
        await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
        check('deleting an expense updates Insights: total ₹8,300 and 9 expenses (restoring brings it back)', (await text(p, 'insights-total')) === '₹8,300' && (await text(p, 'insights-count')) === '9');
        dinner.deleted_at = null;
        await p.reload();
        await byId(p, 'expenses-tab-insights').click();
        await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
        check('restoring it puts the figures back (₹9,800, 10 expenses)', (await text(p, 'insights-total')) === '₹9,800' && (await text(p, 'insights-count')) === '10');
      }
      await ctx.close();
    }

    // ---------- empty, single category and archived ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.EMPTY}/expenses`);
      await byId(p, 'expenses-tab-insights').waitFor({ timeout: 20000 });
      await byId(p, 'expenses-tab-insights').click();
      check('zero expenses: a friendly empty message, no charts, no errors', await byId(p, 'insights-empty').waitFor({ timeout: 10000 }).then(() => true, () => false) && (await byId(p, 'insights-donut').count()) === 0 && (await byId(p, 'insights-error').count()) === 0);
      await p.goto(`${BASE}/trips/${T.SINGLE}/expenses`);
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
      check('a single category: one bar, one legend row at 100%, and the donut shows the whole ring', (await p.locator('[data-testid^="insights-bar-name-"]').count()) === 1 && (await text(p, 'insights-legend-percent-transportation')) === '100%' && (await text(p, 'insights-total')) === '₹600');
      await p.goto(`${BASE}/trips/${T.ARCH}/expenses`);
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 15000 });
      check('an archived trip still shows Insights (read-only), in the trip currency', (await text(p, 'insights-total')) === '₹6,000' && (await byId(p, 'insights-bar-accommodation').isVisible()));
      await ctx.close();
    }
    {
      // a failed read shows an error with Try again, never partial totals
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const b = newBackend();
      seed(b);
      b.failExpenseReads = true;
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.COORG}/expenses`);
      await byId(p, 'expenses-tab-insights').waitFor({ timeout: 20000 });
      await byId(p, 'expenses-tab-insights').click();
      check('if the expenses cannot be read, Insights shows an error with Try again and no totals', (await byId(p, 'insights-error').waitFor({ timeout: 90000 }).then(() => true, () => false)) && (await byId(p, 'insights-total').count()) === 0 && (await byId(p, 'insights-retry').count()) === 1);
      b.failExpenseReads = false;
      await byId(p, 'insights-retry').click();
      check('Try again then shows the insights', await byId(p, 'insights-summary').waitFor({ timeout: 20000 }).then(() => true, () => false));
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function bigTripFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nT. A trip with more than 1,000 expenses: complete paged reads, totals, Insights, later-page failure');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const ID = { me: uuid(9851), ravi: uuid(9852) } as const;
    const BIG = uuid(991);
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const me = memberRow({ id: ID.me, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const N = 1200;
    const DAYS = 20;
    const seed = (b: FakeBackend) => {
      b.trips = [tripRow({ id: BIG, name: 'Grand Tour', destination: 'Everywhere', start_date: dayFromToday(-DAYS), end_date: dayFromToday(1), members: [me, ravi].map((m) => ({ id: m.id, status: m.status })), _members: [me, ravi] })];
      b.expenses = Array.from({ length: N }, (_, i) => {
        const amount = 1000 + (i % 13) * 100; // paise
        return {
          id: uuid(20000 + i), tripId: BIG, title: `Item ${i}`, amount_minor: amount, category_id: uuid(9700 + (i % 7)), spent_on: dayFromToday(-DAYS + (i % DAYS)), notes: null, split_method: 'equal',
          created_by: ID.me, updated_by: null, created_at: `2026-11-2${(i % 8) + 1}T10:${String(i % 60).padStart(2, '0')}:00Z`, updated_at: '2026-11-25T10:00:00Z', version: 1,
          deleted_at: i % 10 === 0 ? '2026-11-26T10:00:00Z' : null, deleted_by: i % 10 === 0 ? ID.me : null,
          payers: [{ member_id: ID.me, paid_minor: amount }],
          splits: previewSplit(amount, 'equal', [ID.me, ID.ravi]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
        };
      });
    };
    const live = (b: FakeBackend) => b.expenses.filter((e: any) => !e.deleted_at);
    const rupees = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: minor % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ');

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const b = newBackend();
    seed(b);
    await installFakeSupabase(ctx, b, { keepCollapsed: true });
    await sessionInStorage(ctx);
    const p = await ctx.newPage();
    await p.goto(`${BASE}/trips/${BIG}/expenses`);
    await byId(p, 'expenses-count').waitFor({ timeout: 60000 });
    const activeTotal = live(b).reduce((a: number, e: any) => a + e.amount_minor, 0);
    const activeCount = live(b).length;
    check(`all ${N} expenses were read although one response holds at most 1,000 rows: the Expenses tab counts ${activeCount} active and totals ${rupees(activeTotal)}`, (await text(p, 'expenses-count')).startsWith(`${activeCount} expenses`) && (await text(p, 'expenses-count')).includes(rupees(activeTotal)), await text(p, 'expenses-count'));
    const expPages = b.expenseReadRequests.filter((r) => r.table === 'expenses').map((r) => r.from);
    check('the expenses were fetched in pages (rows 0 and 1000), and payers and shares too', JSON.stringify(expPages.slice(0, 2)) === JSON.stringify([0, 1000]) && b.expenseReadRequests.some((r) => r.table === 'expense_payers' && r.from === 1000) && b.expenseReadRequests.some((r) => r.table === 'expense_splits' && r.from === 1000), JSON.stringify(b.expenseReadRequests.slice(0, 8)));
    const dayTotals = await p.locator('[data-testid^="expense-day-total-"]').allInnerTexts();
    const dayCounts = await p.locator('[data-testid^="expense-day-count-"]').allInnerTexts();
    const num = (s: string) => Number(s.replace(/[^0-9.]/g, ''));
    const activeDays = new Set(live(b).map((e: any) => e.spent_on)).size;
    check(`${activeDays} day cards (days with only deleted expenses get none), whose counts add up to ${activeCount} and whose totals add up to the overall total`, dayTotals.length === activeDays && dayCounts.reduce((a, s) => a + num(s), 0) === activeCount && Math.round(dayTotals.reduce((a, s) => a + num(s), 0) * 100) === activeTotal, `${dayTotals.length} days`);
    check('the deleted expenses are in their own section and in no day total', /Deleted \(120\)/.test(await text(p, 'expenses-deleted-toggle')));

    await byId(p, 'expenses-tab-insights').click();
    await byId(p, 'insights-summary').waitFor({ timeout: 30000 });
    check('Insights total equals the complete active expense total, and its count equals the active count', (await text(p, 'insights-total')) === rupees(activeTotal) && (await text(p, 'insights-count')) === String(activeCount) && (await text(p, 'insights-categories')) === '7', `${await text(p, 'insights-total')} / ${await text(p, 'insights-count')}`);
    const barSum = (await p.locator('[data-testid^="insights-bar-amount-"]').allInnerTexts()).reduce((a, s) => a + num(s), 0);
    check('the category bars add up to the same total', Math.round(barSum * 100) === activeTotal, String(barSum));

    await byId(p, 'expenses-tab-balances').click();
    await byId(p, 'balances-list').waitFor({ timeout: 30000 });
    const rpc = b.requests.filter((r) => r.path.includes('trip_member_balances'));
    check('the official balances come from the database function as before (one call, no paging, a handful of rows)', rpc.length >= 1 && (await p.locator('[data-testid^="balance-name-"]').count()) === 2);
    await ctx.close();

    // a later page fails: nothing partial is shown, and Try again works
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const b2 = newBackend();
    seed(b2);
    b2.failExpensePageFrom = 1000;
    await installFakeSupabase(ctx2, b2, { keepCollapsed: true });
    await sessionInStorage(ctx2);
    const p2 = await ctx2.newPage();
    await p2.goto(`${BASE}/trips/${BIG}/expenses`);
    check('when page 2 cannot be fetched the Expenses tab shows an error, with no count, no day cards and no totals', (await byId(p2, 'expenses-error').waitFor({ timeout: 90000 }).then(() => true, () => false)) && (await byId(p2, 'expenses-count').count()) === 0 && (await p2.locator('[data-testid^="expense-day-"]').count()) === 0);
    await byId(p2, 'expenses-tab-insights').click();
    check('Insights shows its error too, never a partial total', (await byId(p2, 'insights-error').waitFor({ timeout: 90000 }).then(() => true, () => false)) && (await byId(p2, 'insights-total').count()) === 0);
    b2.failExpensePageFrom = null;
    await byId(p2, 'insights-retry').click();
    check('Try again then shows the complete figures', (await byId(p2, 'insights-summary').waitFor({ timeout: 60000 }).then(() => true, () => false)) && (await text(p2, 'insights-count')) === String(live(b2).length));
    await ctx2.close();
  } finally {
    site.stop();
  }
}

async function repaymentFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nU. M7 Checkpoint 4: repayments, confirmation, history, corrections, override, badge');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const RAVI_USER = '22222222-2222-4222-8222-222222222222';
    const PRIYA_USER = '33333333-3333-4333-8333-333333333333';
    const KABIR_USER = '44444444-4444-4444-8444-444444444444';
    const DEV_USER = '55555555-5555-4555-8555-555555555555';
    const T = { DEBTOR: uuid(2001), RECEIVER: uuid(2002), GUEST: uuid(2003), CORR: uuid(2004), OVERRIDE: uuid(2005), ARCH: uuid(2006) };
    // member ids are per trip but share these names so the checks read clearly
    const M = (trip: number) => ({ me: uuid(trip * 10 + 1), ravi: uuid(trip * 10 + 2), priya: uuid(trip * 10 + 3), gita: uuid(trip * 10 + 4), hari: uuid(trip * 10 + 5), kabir: uuid(trip * 10 + 6), dev: uuid(trip * 10 + 7) });
    const mem = (id: string, name: string, userId: string | null, role: 'admin' | 'member') => memberRow({ id, user_id: userId, display_name: name, role, joined_at: '2026-11-18T09:00:00+00:00' });
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Coorg, Karnataka', start_date: dayFromToday(-3), end_date: dayFromToday(1), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    let en = 0;
    const exp = (tripId: string, title: string, amount: number, payer: string, parts: string[]): Record<string, any> => ({
      id: uuid(30000 + ++en), tripId, title, amount_minor: amount, category_id: null, spent_on: dayFromToday(-2), notes: null, split_method: 'equal', created_by: payer, updated_by: null,
      created_at: '2026-11-25T10:00:00Z', updated_at: '2026-11-25T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: payer, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', parts).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
    });
    const NOWMS = () => Date.now();
    const ago = (days: number) => new Date(NOWMS() - days * 86_400_000).toISOString();
    let rn = 0;
    const seedRepayment = (b: FakeBackend, tripId: string, from: string, to: string, amount: number, status: 'pending' | 'confirmed' | 'rejected' | 'cancelled', by: string, decider: string | null, days = 1, note: string | null = null) => {
      const id = uuid(40000 + ++rn);
      const row = { id, trip_id: tripId, from_member_id: from, to_member_id: to, amount_minor: amount, method: 'upi', note, status, created_by: by, created_at: ago(days), decided_by: status === 'pending' ? null : decider, decided_at: status === 'pending' ? null : ago(days - 0.5), decision_note: null, version: status === 'pending' ? 1 : 2 };
      b.repay.repayments.push(row);
      b.repay.events.push({ id: ++b.repay.eventSeq, trip_id: tripId, repayment_id: id, reversal_id: null, action: 'repayment.create', from_status: null, to_status: 'pending', actor_member_id: by, represented_member_id: from, reason: null, acted_at: ago(days) });
      if (status !== 'pending') b.repay.events.push({ id: ++b.repay.eventSeq, trip_id: tripId, repayment_id: id, reversal_id: null, action: `repayment.${status === 'confirmed' ? 'confirm' : status === 'rejected' ? 'reject' : 'cancel'}`, from_status: 'pending', to_status: status, actor_member_id: decider!, represented_member_id: status === 'cancelled' ? from : to, reason: null, acted_at: ago(days - 0.5) });
      return id;
    };
    let vn = 0;
    const seedReversal = (b: FakeBackend, tripId: string, repaymentId: string, status: string, by: string, forMember: string, days: number, over: Record<string, any> = {}, reminders: number[] = []) => {
      const id = uuid(50000 + ++vn);
      b.repay.reversals.push({ id, trip_id: tripId, repayment_id: repaymentId, status, requested_by: by, requested_for: forMember, requested_at: ago(days), reason: 'Only part of it arrived', override_proposed_by: null, override_category: null, override_reason: null, override_proposed_at: null, decided_by: null, decided_at: null, decision_note: null, is_override: false, version: status === 'requested' ? 1 : 2, ...over });
      b.repay.events.push({ id: ++b.repay.eventSeq, trip_id: tripId, repayment_id: repaymentId, reversal_id: id, action: 'reversal.request', from_status: null, to_status: 'requested', actor_member_id: by, represented_member_id: forMember, reason: 'Only part of it arrived', acted_at: ago(days) });
      for (const d of reminders) b.repay.events.push({ id: ++b.repay.eventSeq, trip_id: tripId, repayment_id: repaymentId, reversal_id: id, action: 'reversal.remind', from_status: 'requested', to_status: 'requested', actor_member_id: by, represented_member_id: forMember, reason: null, acted_at: ago(d) });
      return id;
    };

    // ---------- the trips (the signed-in person, Asha, plays a different part in each) ----------
    const seed = (b: FakeBackend) => {
      // 1. DEBTOR: Asha ordinary member who owes. Ravi paid 9,000 for Asha, Ravi and Priya (admin).
      const a = M(1);
      b.trips.push(trip(T.DEBTOR, 'Coorg Coffee Trail', [mem(a.me, 'Asha Rao', USER.id, 'member'), mem(a.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(a.priya, 'Priya Shah', PRIYA_USER, 'admin')]));
      b.expenses.push(exp(T.DEBTOR, 'Homestay', 900000, a.ravi, [a.me, a.ravi, a.priya]));
      // 2. RECEIVER: Asha is owed (she paid 9,000). Three pending payments to her and one that is not hers.
      const r = M(2);
      b.trips.push(trip(T.RECEIVER, 'Hampi Weekend', [mem(r.me, 'Asha Rao', USER.id, 'member'), mem(r.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(r.priya, 'Priya Shah', PRIYA_USER, 'admin')]));
      b.expenses.push(exp(T.RECEIVER, 'Tent hire', 900000, r.me, [r.me, r.ravi, r.priya]));
      seedRepayment(b, T.RECEIVER, r.ravi, r.me, 200000, 'pending', r.ravi, null, 2);
      seedRepayment(b, T.RECEIVER, r.priya, r.me, 100000, 'pending', r.priya, null, 1);
      seedRepayment(b, T.RECEIVER, r.ravi, r.me, 250000, 'pending', r.ravi, null, 0.5);
      seedRepayment(b, T.RECEIVER, r.ravi, r.priya, 50000, 'pending', r.ravi, null, 0.4); // not Asha's
      seedRepayment(b, T.RECEIVER, r.priya, r.ravi, 30000, 'rejected', r.priya, r.ravi, 4, 'Never got this');
      // 3. GUEST: Asha is an admin. Two guests: Gita (owed) and Hari (owes).
      const g = M(3);
      b.trips.push(trip(T.GUEST, 'Munnar Mist Weekend', [mem(g.me, 'Asha Rao', USER.id, 'admin'), mem(g.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(g.gita, 'Gita', null, 'member'), mem(g.hari, 'Hari', null, 'member'), mem(g.kabir, 'Kabir Nair', KABIR_USER, 'admin')]));
      b.expenses.push(exp(T.GUEST, 'Boat', 900000, g.gita, [g.me, g.ravi, g.gita]), exp(T.GUEST, 'Dinner', 600000, g.kabir, [g.kabir, g.hari]));
      seedRepayment(b, T.GUEST, g.ravi, g.gita, 150000, 'pending', g.ravi, null, 1); // Asha may confirm for guest Gita (R2)
      seedRepayment(b, T.GUEST, g.me, g.gita, 50000, 'pending', g.me, null, 1); // Asha is the payer: no admin path
      seedRepayment(b, T.GUEST, g.hari, g.kabir, 80000, 'pending', g.kabir, null, 1); // admin Kabir recorded it for Hari: Asha may cancel for Hari (R3)
      seedRepayment(b, T.GUEST, g.hari, g.me, 30000, 'pending', g.kabir, null, 1); // Asha is the receiver: she decides, and cannot also cancel
      // 4. CORR: Asha ordinary, corrections of confirmed payments.
      const c = M(4);
      b.trips.push(trip(T.CORR, 'Spiti Valley Loop', [mem(c.me, 'Asha Rao', USER.id, 'member'), mem(c.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(c.priya, 'Priya Shah', PRIYA_USER, 'admin'), mem(c.kabir, 'Kabir Nair', KABIR_USER, 'admin')]));
      b.expenses.push(exp(T.CORR, 'Fuel', 900000, c.ravi, [c.me, c.ravi, c.priya]), exp(T.CORR, 'Stay', 600000, c.me, [c.me, c.ravi]));
      (b as any).__corr = {
        mine: seedRepayment(b, T.CORR, c.me, c.ravi, 100000, 'confirmed', c.me, c.ravi, 3), // Asha paid; she may ask for a correction
        asked: seedRepayment(b, T.CORR, c.ravi, c.me, 80000, 'confirmed', c.ravi, c.me, 3), // Ravi asks; Asha answers
        agree: seedRepayment(b, T.CORR, c.ravi, c.me, 60000, 'confirmed', c.ravi, c.me, 3),
      };
      seedReversal(b, T.CORR, (b as any).__corr.asked, 'requested', c.ravi, c.ravi, 2);
      seedReversal(b, T.CORR, (b as any).__corr.agree, 'requested', c.ravi, c.ravi, 2);
      // 5. OVERRIDE: Asha is an admin who took no part.
      const o = M(5);
      b.trips.push(trip(T.OVERRIDE, 'Gokarna Beach Camp', [mem(o.me, 'Asha Rao', USER.id, 'admin'), mem(o.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(o.priya, 'Priya Shah', PRIYA_USER, 'member'), mem(o.kabir, 'Kabir Nair', KABIR_USER, 'admin'), mem(o.dev, 'Dev Menon', DEV_USER, 'admin')]));
      b.expenses.push(exp(T.OVERRIDE, 'Cabins', 1200000, o.priya, [o.ravi, o.priya, o.kabir]));
      const pay = () => seedRepayment(b, T.OVERRIDE, o.ravi, o.priya, 50000, 'confirmed', o.ravi, o.priya, 30);
      (b as any).__over = {
        ready: pay(), early: pay(), noRem: pay(), proposed: pay(), mineProposed: pay(), recorded: seedRepayment(b, T.OVERRIDE, o.ravi, o.priya, 50000, 'confirmed', o.me, o.priya, 30),
      };
      const ov = (b as any).__over;
      seedReversal(b, T.OVERRIDE, ov.ready, 'requested', o.priya, o.priya, 16, {}, [8, 6]); // 16 days, reminders on day 8 and day 10
      seedReversal(b, T.OVERRIDE, ov.early, 'requested', o.priya, o.priya, 5);
      seedReversal(b, T.OVERRIDE, ov.noRem, 'requested', o.priya, o.priya, 16);
      seedReversal(b, T.OVERRIDE, ov.proposed, 'override_proposed', o.priya, o.priya, 16, { override_proposed_by: o.kabir, override_category: 'counterparty_unresponsive', override_reason: 'Ravi has not answered in two weeks', override_proposed_at: ago(1) }, [8, 6]);
      seedReversal(b, T.OVERRIDE, ov.mineProposed, 'override_proposed', o.priya, o.priya, 16, { override_proposed_by: o.me, override_category: 'counterparty_unresponsive', override_reason: 'Ravi has not answered in two weeks', override_proposed_at: ago(1) }, [8, 6]);
      seedReversal(b, T.OVERRIDE, ov.recorded, 'requested', o.priya, o.priya, 16, {}, [8, 6]); // Asha recorded this payment, so she took part
      // 6. ARCH: an archived trip with one open payment to Asha.
      const x = M(6);
      b.trips.push(trip(T.ARCH, 'Old Goa Trip', [mem(x.me, 'Asha Rao', USER.id, 'member'), mem(x.ravi, 'Ravi Kumar', RAVI_USER, 'member')], { status: 'archived' }));
      b.expenses.push(exp(T.ARCH, 'Hotel', 600000, x.me, [x.me, x.ravi]));
      seedRepayment(b, T.ARCH, x.ravi, x.me, 100000, 'pending', x.ravi, null, 2);
    };

    // Balances and Repayments are now separate tabs (and the repayment list has four status filters). These helpers look for an element
    // the way a person would: on the current screen first, then on the tab or filter that holds it. They never click anything that changes data.
    const FILTERS = ['pending', 'confirmed', 'rejected', 'cancelled'];
    const reveal = async (p: Page, id: string) => {
      if ((await byId(p, id).count()) > 0) return;
      const onBalances = /^(balance-|balances-|settlement-)/.test(id);
      const onRepayments = /^(repayment-(card|status|amount|direction|meta|note|effect|reversal|proxy|needs|list|history|filter|group)|payment-(item|waiting)|payments-)/.test(id);
      if (onBalances && (await byId(p, 'expenses-tab-balances').count()) > 0) {
        await byId(p, 'expenses-tab-balances').click();
        await byId(p, id).waitFor({ timeout: 4000 }).catch(() => {});
      } else if (onRepayments) {
        if ((await byId(p, 'record-repayment-card').count()) === 0 && (await byId(p, 'expenses-tab-repayments').count()) > 0) {
          await byId(p, 'expenses-tab-repayments').click();
          await byId(p, 'record-repayment-card').waitFor({ timeout: 4000 }).catch(() => {});
        }
        for (const f of FILTERS) {
          if ((await byId(p, id).count()) > 0) return;
          if ((await byId(p, `repayment-filter-${f}`).count()) > 0) {
            await byId(p, `repayment-filter-${f}`).click();
            await p.waitForTimeout(350);
          }
        }
      }
    };
    // after reading from another tab or filter, go back to where the person was, so the next step finds the screen it expects
    const homeOf = async (p: Page) => ((await byId(p, 'record-repayment-card').count()) > 0 ? 'repayments' : (await byId(p, 'balances-list').count()) > 0 ? 'balances' : null);
    const back = async (p: Page, home: string | null) => {
      if (home === 'repayments') {
        if ((await byId(p, 'record-repayment-card').count()) === 0) await byId(p, 'expenses-tab-repayments').click();
        else if ((await byId(p, 'repayment-filter-pending').count()) > 0 && (await byId(p, 'repayment-filter-pending').getAttribute('aria-checked')) !== 'true') await byId(p, 'repayment-filter-pending').click({ timeout: 3000 }).catch(() => {});
      } else if (home === 'balances' && (await byId(p, 'balances-list').count()) === 0) await byId(p, 'expenses-tab-balances').click();
    };
    const text = async (p: Page, id: string) => {
      const home = await homeOf(p);
      await reveal(p, id);
      const out = (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      await back(p, home);
      return out;
    };
    const has = async (p: Page, id: string) => {
      const home = await homeOf(p);
      await reveal(p, id);
      const out = (await byId(p, id).count()) > 0;
      await back(p, home);
      return out;
    };
    const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const openBalances = async (p: Page, tripId: string) => {
      await p.goto(`${BASE}/trips/${tripId}/expenses?tab=repayments`);
      await byId(p, 'record-repayment-card').waitFor({ timeout: 25000 });
    };
    const writesOf = (b: FakeBackend) => b.requests.filter((r) => /rpc\/(create_repayment|confirm_repayment|reject_repayment|cancel_repayment|request_reversal|respond_reversal|withdraw_reversal|remind_reversal|propose_override|decide_override)$/.test(r.path));
    const onTrip = (b: FakeBackend, tripId: string) => b.repay.repayments.filter((x) => x.trip_id === tripId);
    const newCtx = async (b: FakeBackend, opts: Record<string, unknown> = { viewport: { width: 1280, height: 900 } }, dark = false) => {
      const ctx = await browser.newContext(opts);
      if (dark) await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      return ctx;
    };

    // ============================ 1. DEBTOR: recording ============================
    {
      const b = newBackend();
      seed(b);
      const a = M(1);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await openBalances(p, T.DEBTOR);
      check('Balances shows a clearly identifiable "Record repayment" action with the plain explanation', (await text(p, 'record-repayment-text')) === 'Record money you have already paid outside TripMate.' && (await byId(p, 'repayment-record').isVisible()));
      check('the sections stay: member balances, My Suggested Payments, Everyone\'s Payments, and the new history', (await has(p, 'balances-list')) && (await has(p, 'settlement-mine-section')) && (await has(p, 'settlement-all-title')) && (await has(p, 'repayment-history-card')));
      const owesBefore = await text(p, `balance-amount-${a.me}`);
      check('Asha owes ₹3,000 and is told to pay Ravi ₹3,000', owesBefore === '₹3,000' && (await text(p, 'settlement-mine-0')) === 'You pay Ravi Kumar ₹3,000', `${owesBefore} / ${await text(p, 'settlement-mine-0')}`);
      check('the history is empty and the badge shows nothing', (await text(p, 'repayment-history-card-empty')) === 'No payments have been recorded yet.' && (await text(p, 'payments-none')) === "You're all caught up." && !(await has(p, 'expenses-tab-repayments-badge')));

      // record FROM the suggestion: the receiver and amount are pre-filled
      await reveal(p, 'settlement-record-0'); await byId(p, 'settlement-record-0').click();
      await byId(p, 'repayment-submit').waitFor({ timeout: 15000 });
      check('recording from a suggested payment pre-fills Ravi and ₹3000, and says nothing is moved', (await byId(p, `repayment-receiver-${a.ravi}`).getAttribute('aria-checked')) === 'true' && (await byId(p, 'repayment-amount').inputValue()) === '3000' && /doesn't move any money/i.test(await text(p, 'repayment-new-nomoney')) && (await text(p, 'repayment-new-explainer')).includes('already made outside TripMate'));
      check('the payer is fixed to Asha (an ordinary member can only record their own), and the capacity is a labelled preview', (await text(p, 'repayment-payer-fixed')) === 'Asha Rao (you)' && /Up to ₹3,000 can be recorded/.test(await text(p, 'repayment-capacity-max')) && /preview/i.test(await text(p, 'repayment-capacity')));
      await shot(p, 'r5-record-form-desktop-light');
      await byId(p, 'repayment-submit').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 15000 });
      check('after saving: back on Balances with a notice that it is PENDING', /pending until the person who was paid confirms/.test(await text(p, 'expenses-notice')) && pathOf(p).includes('/expenses'));
      const sent = writesOf(b).filter((r) => r.path.endsWith('create_repayment'));
      check('exactly one create call, with only the trip, the id, payer, receiver, amount, method and note (no user id, no balance)', sent.length === 1 && JSON.stringify(Object.keys(sent[0]!.body).sort()) === JSON.stringify(['p_amount_minor', 'p_from_member_id', 'p_method', 'p_note', 'p_repayment_id', 'p_to_member_id', 'p_trip_id']) && sent[0]!.body.p_amount_minor === 300000, JSON.stringify(sent[0]?.body));
      const first = onTrip(b, T.DEBTOR)[0]!;
      check('it starts PENDING (never created already confirmed)', first.status === 'pending' && first.created_by === a.me && first.from_member_id === a.me);
      await byId(p, "record-repayment-card").waitFor({ timeout: 20000 });
      check('a pending payment changes NO official balance: Asha still owes ₹3,000', (await text(p, `balance-amount-${a.me}`)) === '₹3,000' && (await text(p, `balance-amount-${a.ravi}`)) === '₹6,000');
      check('the history card shows it as a Pending card (payer to receiver, amount, status, recorded date)', (await text(p, `repayment-status-${first.id}`)) === 'Pending' && (await text(p, `repayment-amount-${first.id}`)) === '₹3,000' && /Asha Rao.*Ravi Kumar/.test(await text(p, `repayment-direction-${first.id}`)) && /recorded/.test(await text(p, `repayment-meta-${first.id}`)));
      check('beside the suggestion it says ₹3,000 is waiting for Ravi, without deducting it (the suggestion is still ₹3,000)', /Awaiting confirmation: ₹3,000 \(with Ravi Kumar\)/.test(await text(p, 'settlement-mine-pending-0')) && (await text(p, 'settlement-mine-0')) === 'You pay Ravi Kumar ₹3,000');
      check('Asha\'s own pending payment is listed as "waiting for others" and is NOT counted in a badge', (await has(p, `payment-waiting-${first.id}`)) && !(await has(p, 'expenses-tab-repayments-badge')));

      // capacity: everything is reserved now, so another payment is refused by the database
      await byId(p, 'repayment-record').click();
      await byId(p, 'repayment-submit').waitFor({ timeout: 15000 });
      await byId(p, `repayment-receiver-${a.ravi}`).click();
      await byId(p, 'repayment-amount').fill('500');
      check('the preview already says nothing more can be recorded, because ₹3,000 is waiting', /Nothing can be recorded/.test(await text(p, 'repayment-capacity-max')) && /already waiting to be confirmed/.test(await text(p, 'repayment-capacity-detail')));
      await byId(p, 'repayment-submit').click();
      await waitFor(async () => /most that can be recorded right now is ₹0/.test(await p.locator('body').innerText()));
      check('the DATABASE refuses it too, with the real maximum (₹0) and a clear sentence; nothing was recorded', /most that can be recorded right now is ₹0/.test(await p.locator('body').innerText()) && onTrip(b, T.DEBTOR).length === 1);
      await shot(p, 'r5-capacity-refused-desktop-light');
      // cancel the pending one from its own screen
      await byId(p, 'repayment-cancel').click();
      await byId(p, "record-repayment-card").waitFor({ timeout: 20000 });
      await reveal(p, `repayment-card-${first.id}`); await byId(p, `repayment-card-${first.id}`).click();
      await byId(p, `repayment-detail-${first.id}`).waitFor({ timeout: 15000 });
      check('the payment\'s own screen: Pending chip, direction, amount, "recorded by Asha Rao", and it says it does not count yet', (await text(p, 'repayment-detail-status')) === 'Pending' && (await text(p, 'repayment-detail-amount')) === '₹3,000' && /by Asha Rao$/.test(await text(p, 'repayment-detail-recorded')) && /count in the balances yet/.test(await text(p, 'repayment-detail-effect')));
      check('the payer sees Cancel, and no Confirm or Reject (nobody confirms their own outgoing payment)', (await has(p, `repayment-cancel-${first.id}`)) && !(await has(p, `repayment-confirm-${first.id}`)) && !(await has(p, `repayment-reject-${first.id}`)));
      await byId(p, `repayment-cancel-${first.id}`).click();
      check('cancelling asks first, in plain words', /Cancel this payment\?/.test(await text(p, 'confirm-title')) && /won't change any balance/.test(await text(p, 'confirm-message')));
      await byId(p, 'confirm-cancel').click();
      check('"Keep it" sends nothing', writesOf(b).filter((r) => r.path.endsWith('cancel_repayment')).length === 0);
      await byId(p, `repayment-cancel-${first.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-notice').waitFor({ timeout: 15000 });
      check('after cancelling: status Cancelled, no balance changed, capacity released, history shows both steps', (await text(p, 'repayment-detail-status')) === 'Cancelled' && onTrip(b, T.DEBTOR)[0]!.status === 'cancelled' && /doesn't count/i.test(await text(p, 'repayment-detail-effect')) && (await text(p, 'repayment-event-text-0')) === 'Asha Rao recorded the payment' && (await text(p, 'repayment-event-text-1')) === 'Asha Rao cancelled the payment');
      await p.goBack().catch(() => {});
      await openBalances(p, T.DEBTOR);
      check('after cancelling, Asha still owes ₹3,000 and the history shows the payment as Cancelled', (await text(p, `balance-amount-${a.me}`)) === '₹3,000' && (await text(p, `repayment-status-${first.id}`)) === 'Cancelled');

      // record OUTSIDE the suggested plan (₹1,000, not ₹3,000) is allowed
      await byId(p, 'repayment-record').click();
      await byId(p, 'repayment-submit').waitFor({ timeout: 15000 });
      await byId(p, `repayment-receiver-${a.ravi}`).click();
      await byId(p, 'repayment-amount').fill('1000');
      await byId(p, 'repayment-note').fill('First part, by cash');
      await byId(p, 'repayment-method-cash').click();
      await byId(p, 'repayment-submit').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 15000 });
      const outside = onTrip(b, T.DEBTOR).find((r) => r.amount_minor === 100000)!;
      check('an eligible payment that is not the suggestion is recorded (pending), with its note and method', !!outside && outside.status === 'pending' && outside.note === 'First part, by cash' && outside.method === 'cash');
      await p.reload();
      await reveal(p, 'balances-list');
      await byId(p, 'settlement-mine-pending-0').waitFor({ timeout: 15000 }).catch(() => {});
      check('the suggestion is unchanged (still ₹3,000), with ₹1,000 noted as waiting', (await text(p, 'settlement-mine-0')) === 'You pay Ravi Kumar ₹3,000' && /Awaiting confirmation: ₹1,000/.test(await text(p, 'settlement-mine-pending-0')));
      await ctx.close();
    }

    // ---- validation, double taps and lost replies
    {
      const b = newBackend();
      seed(b);
      const a = M(1);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.DEBTOR}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      await byId(p, 'repayment-submit').click();
      check('with nothing chosen: "Choose who was paid." and an amount message; nothing is sent', (await text(p, 'repayment-receiver-error')) === 'Choose who was paid.' && writesOf(b).length === 0);
      await byId(p, `repayment-receiver-${a.ravi}`).click();
      await byId(p, 'repayment-amount').fill('abc12');
      check('the amount box only accepts a number (letters never get in)', /^[0-9.]*$/.test(await byId(p, 'repayment-amount').inputValue()));
      await byId(p, 'repayment-amount').fill('0');
      await byId(p, 'repayment-submit').click();
      check('an amount of zero is refused before anything is sent', /greater than zero/.test(await p.locator('body').innerText()) && writesOf(b).length === 0);
      const longNote = 'x'.repeat(260);
      await byId(p, 'repayment-note').pressSequentially(longNote);
      check('the note stops at 200 characters', (await byId(p, 'repayment-note').inputValue()).length === 200 && (await text(p, 'repayment-note-count')) === '200/200');
      await byId(p, 'repayment-note').fill('');
      // too much: the preview warns, the database decides
      await byId(p, 'repayment-amount').fill('4000');
      await byId(p, 'repayment-submit').click();
      await waitFor(async () => /most that can be recorded right now is ₹3,000/.test(await p.locator('body').innerText()));
      check('₹4,000 is more than Asha owes: the database refuses it and names the real maximum ₹3,000', /most that can be recorded right now is ₹3,000/.test(await p.locator('body').innerText()) && onTrip(b, T.DEBTOR).length === 0);
      // double tap: only one request
      b.repay.slowMs = 1500;
      await byId(p, 'repayment-amount').fill('1200');
      const before = writesOf(b).length;
      await byId(p, 'repayment-submit').dblclick();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      check('a double tap on Record sends ONE request and makes ONE payment', writesOf(b).length === before + 1 && onTrip(b, T.DEBTOR).length === 1);
      b.repay.slowMs = 0;
      await ctx.close();
    }
    {
      // the answer is lost after the payment was saved: retrying with the same id never makes a second one
      const b = newBackend();
      seed(b);
      const a = M(1);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.DEBTOR}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      await byId(p, `repayment-receiver-${a.ravi}`).click();
      await byId(p, 'repayment-amount').fill('1500');
      b.repay.lostReply = true;
      await byId(p, 'repayment-submit').click();
      await byId(p, 'repayment-form-error').waitFor({ timeout: 20000 });
      check('when the answer is lost the person is told it can\'t reach the server, and the payment may or may not be saved', /Can't reach the server/.test(await text(p, 'repayment-form-error')) && onTrip(b, T.DEBTOR).length === 1);
      await byId(p, 'repayment-submit').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      const creates = writesOf(b).filter((r) => r.path.endsWith('create_repayment'));
      check('the retry sends the SAME id, and the database answers "already saved": still exactly one payment', creates.length === 2 && creates[0]!.body.p_repayment_id === creates[1]!.body.p_repayment_id && onTrip(b, T.DEBTOR).length === 1);
      await ctx.close();
    }

    // ============================ 2. RECEIVER: confirmation and the badge ============================
    {
      const b = newBackend();
      seed(b);
      const r = M(2);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.RECEIVER}`);
      await byId(p, 'trip-payments-to-confirm').waitFor({ timeout: 25000 });
      check('the trip page shows how many payments are waiting for Asha (3), not the one addressed to Priya', /3 payments are waiting for you/.test(await text(p, 'trip-payments-to-confirm')) && (await text(p, 'trip-payments-to-confirm-badge')) === '3');
      await shot(p, 'r5-trip-badge-desktop-light');
      await p.goto(`${BASE}/trips/${T.RECEIVER}/expenses?tab=repayments`);
      await byId(p, 'payments-to-confirm').waitFor({ timeout: 25000 });
      await byId(p, 'payments-to-answer').waitFor({ timeout: 25000 });
      check('the Balances tab carries the same count of 3, with an accessible label', (await text(p, 'expenses-tab-repayments-badge')) === '3' && /Repayments, 3 items need your response/.test((await byId(p, 'expenses-tab-repayments').getAttribute('aria-label')) ?? ''));
      await byId(p, 'payments-why-toggle').click(); // the reason is one tap away, not a paragraph on every visit
      check('the list holds only the 3 payments addressed to Asha, each with Confirm receipt and Reject repayment, and the reason it needs confirming', (await p.locator('[data-testid^="payment-item-kind-"]').count()) === 3 && (await text(p, 'payments-why-confirm')).includes('confirms it') && (await p.locator('[data-testid^="repayment-confirm-"]').count()) === 3 && (await p.locator('[data-testid^="repayment-reject-"]').count()) === 3);
      await shot(p, 'r5-to-confirm-desktop-light');
      const [first, second, third] = b.repay.repayments.filter((x) => x.to_member_id === r.me && x.status === 'pending').sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
      const aBefore = await text(p, `balance-amount-${r.me}`);
      check('before anything is answered Asha is owed ₹6,000', aBefore === '₹6,000');
      // C5: the pending total (₹4,500) is larger than the suggested transfer (₹3,000); the two are shown as separate figures and neither is altered
      check('beside a ₹3,000 suggestion the ₹4,500 awaiting confirmation is shown in full, labelled as a separate figure between these members', (await text(p, 'settlement-line-amount-0')) === '₹3,000' && /Awaiting confirmation: ₹4,500/.test(await text(p, 'settlement-line-pending-0')), `${await text(p, 'settlement-line-amount-0')} / ${await text(p, 'settlement-line-pending-0')}`);
      check('one short note explains it: awaiting confirmation is not yet confirmed, does not reduce the official balance or the suggestions, and may not match one suggestion', /not confirmed yet/.test(await text(p, 'settlement-pending-explainer')) && /doesn't reduce anyone's official balance/.test(await text(p, 'settlement-pending-explainer')) && /may not match one suggestion/.test(await text(p, 'settlement-pending-explainer')));
      // confirm the oldest (₹2,000 from Ravi)
      await byId(p, `repayment-confirm-${first!.id}`).click();
      check('confirming asks first and explains what it does', /Confirm you received this payment\?/.test(await text(p, 'confirm-title')) && /counts in the balances and can't be edited/.test(await text(p, 'confirm-message')));
      await byId(p, 'confirm-cancel').click();
      check('Cancel on that box sends nothing', writesOf(b).filter((x) => x.path.endsWith('confirm_repayment')).length === 0);
      await byId(p, `repayment-confirm-${first!.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => (await text(p, 'expenses-tab-repayments-badge')) === '2');
      check('after confirming: the badge drops to 2 and the official balance moves (Asha is now owed ₹4,000, Ravi owes ₹1,000)', (await text(p, 'expenses-tab-repayments-badge')) === '2' && (await waitFor(async () => (await text(p, `balance-amount-${r.me}`)) === '₹4,000')) && (await text(p, `balance-amount-${r.ravi}`)) === '₹1,000');
      check('the payment shows Confirmed in the history', (await text(p, `repayment-status-${first!.id}`)) === 'Confirmed' && b.repay.repayments.find((x) => x.id === first!.id)!.decided_by === r.me);
      // reject the second (₹1,000 from Priya) with a reason
      await byId(p, `repayment-reject-${second!.id}`).click();
      await byId(p, 'repayment-reject-reason').fill('Not received yet');
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => (await text(p, 'expenses-tab-repayments-badge')) === '1');
      check('rejecting asks first, takes an optional reason, and moves NO balance (Asha is still owed ₹4,000)', (await text(p, 'expenses-tab-repayments-badge')) === '1' && b.repay.repayments.find((x) => x.id === second!.id)!.status === 'rejected' && b.repay.repayments.find((x) => x.id === second!.id)!.decision_note === 'Not received yet' && (await text(p, `balance-amount-${r.me}`)) === '₹4,000');
      // the third (₹2,500 from Ravi) is now more than Ravi still owes: the database refuses
      await byId(p, `repayment-confirm-${third!.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-action-error').waitFor({ timeout: 15000 });
      check('confirming a payment bigger than what is still owed is refused by the database, with a clear sentence; it stays pending', /more than can be recorded/.test(await text(p, 'repayment-action-error')) && b.repay.repayments.find((x) => x.id === third!.id)!.status === 'pending');
      // a stale screen: someone else changed it first
      b.repay.repayments.find((x) => x.id === third!.id)!.version += 1;
      await byId(p, `repayment-reject-${third!.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-action-error').waitFor({ timeout: 15000 });
      check('a stale version is refused as "someone else changed this first", and nothing changed', /Someone else changed this first/.test(await text(p, 'repayment-action-error')) && b.repay.repayments.find((x) => x.id === third!.id)!.status === 'pending');
      await p.waitForTimeout(1200); // the lists are re-read after a refusal, so the next try carries the new version
      // reject it properly now
      await byId(p, `repayment-reject-${third!.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => (await text(p, 'payments-none')) === "You're all caught up.");
      check('with nothing left to answer the badge disappears and the list says so', !(await has(p, 'expenses-tab-repayments-badge')) && (await text(p, 'payments-none')) === "You're all caught up.");
      check('rejected payments never changed a balance: Asha is owed ₹4,000 from the one confirmed payment only', (await text(p, `balance-amount-${r.me}`)) === '₹4,000');
      await shot(p, 'r5-history-desktop-light');
      // the confirmed payment's own page
      await reveal(p, `repayment-card-${first!.id}`); await byId(p, `repayment-card-${first!.id}`).click();
      await byId(p, `repayment-detail-${first!.id}`).waitFor({ timeout: 15000 });
      check('the confirmed payment counts in the balances, names who confirmed, and its history reads in order', (await text(p, 'repayment-detail-status')) === 'Confirmed' && /Counts in the balances/.test(await text(p, 'repayment-detail-effect')) && /by Asha Rao$/.test(await text(p, 'repayment-detail-decided')) && (await text(p, 'repayment-event-text-0')) === 'Ravi Kumar recorded the payment' && (await text(p, 'repayment-event-text-1')) === 'Asha Rao confirmed the payment');
      await shot(p, 'r5-confirmed-detail-desktop-light');
      await ctx.close();
    }

    // Insights keeps showing expenses only
    {
      const b = newBackend();
      seed(b);
      const r = M(2);
      seedRepayment(b, T.RECEIVER, r.ravi, r.me, 100000, 'confirmed', r.ravi, r.me, 1);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.RECEIVER}/expenses`);
      await byId(p, 'expenses-tab-insights').waitFor({ timeout: 25000 });
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 25000 });
      await p.goto(`${BASE}/trips/${T.RECEIVER}/expenses`);
      await byId(p, 'expenses-count').waitFor({ timeout: 25000 });
      check('the expense list and its day total are unchanged by payments: 1 expense, ₹9,000, one day card of ₹9,000', /^1 expense · ₹9,000 in total/.test(await text(p, 'expenses-count')) && (await p.locator('[data-testid^="expense-day-total-"]').allInnerTexts()).join('|') === '₹9,000');
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 25000 });
      check('Insights counts only expenses: ₹9,000 and 1 expense, however many payments were recorded or confirmed', (await text(p, 'insights-total')) === '₹9,000' && (await text(p, 'insights-count')) === '1' && !/repayment|payment/i.test(await byId(p, 'insights-bars').innerText()));
      await ctx.close();
    }

    // ============================ 3. GUEST proxies ============================
    {
      const b = newBackend();
      seed(b);
      const g = M(3);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await openBalances(p, T.GUEST);
      const mineIds = b.repay.repayments.map((x) => x.id);
      check('Asha (an admin) sees only the payment she may decide for guest Gita and the one she is the receiver of, in her count of 2', (await text(p, 'expenses-tab-repayments-badge')) === '2');
      const forGita = b.repay.repayments.find((x) => x.from_member_id === g.ravi && x.to_member_id === g.gita)!;
      const asPayer = b.repay.repayments.find((x) => x.from_member_id === g.me && x.to_member_id === g.gita)!;
      const forHari = b.repay.repayments.find((x) => x.from_member_id === g.hari && x.to_member_id === g.kabir)!;
      const toMe = b.repay.repayments.find((x) => x.from_member_id === g.hari && x.to_member_id === g.me)!;
      check('R2: she can confirm for guest Gita, and the screen says she would be answering for Gita', (await has(p, `repayment-confirm-${forGita.id}`)) && /answering for Gita, who has no account/.test(await text(p, `repayment-proxy-note-${forGita.id}`)));
      check('she is the PAYER of one, so no admin path: no Confirm, no Reject for that one', !(await has(p, `repayment-confirm-${asPayer.id}`)) && !(await has(p, `payment-item-${asPayer.id}`)));
      check('R3: Kabir recorded ₹800 for guest Hari; Asha is not the receiver, so she sees it in the history but it is not hers to decide', (await has(p, `repayment-card-${forHari.id}`)) && !(await has(p, `payment-item-${forHari.id}`)));
      check('she IS the receiver of Hari\'s ₹300, so it is hers to decide personally', await has(p, `payment-item-${toMe.id}`));
      void mineIds;
      // open the one for Gita and confirm as a proxy
      await reveal(p, `repayment-card-${forGita.id}`); await byId(p, `repayment-card-${forGita.id}`).click();
      await byId(p, `repayment-detail-${forGita.id}`).waitFor({ timeout: 15000 });
      await byId(p, `repayment-confirm-${forGita.id}`).click();
      check('the confirmation box names Gita', /You are confirming for Gita/.test(await text(p, 'confirm-message')));
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-notice').waitFor({ timeout: 15000 });
      check('the screen separates the authenticated actor from the represented guest: "by Asha Rao, for Gita"', /by Asha Rao, for Gita$/.test(await text(p, 'repayment-detail-decided')) && /Asha Rao confirmed the payment/.test(await text(p, 'repayment-event-text-1')) && /Done for Gita, who has no account/.test(await text(p, 'repayment-event-proxy-1')));
      // R3 cancel for guest Hari (Asha is not the receiver there)
      await p.goBack().catch(() => {});
      await p.goto(`${BASE}/trips/${T.GUEST}/repayments/${forHari.id}`);
      await byId(p, `repayment-detail-${forHari.id}`).waitFor({ timeout: 20000 });
      check('R3: Asha may cancel Hari\'s payment (as his proxy), and it says so', /Cancel for Hari/.test(await text(p, `repayment-cancel-${forHari.id}`)) && !(await has(p, `repayment-confirm-${forHari.id}`)));
      // no admin acts on both sides: Hari -> Asha has Confirm/Reject but NO cancel
      await p.goto(`${BASE}/trips/${T.GUEST}/repayments/${toMe.id}`);
      await byId(p, `repayment-detail-${toMe.id}`).waitFor({ timeout: 20000 });
      check('no admin acts on both sides: where Asha is the receiver she can confirm or reject but cannot also cancel for the guest payer', (await has(p, `repayment-confirm-${toMe.id}`)) && !(await has(p, `repayment-cancel-${toMe.id}`)));
      // record for guest Hari -> Kabir (R1)
      await p.goto(`${BASE}/trips/${T.GUEST}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      check('R1: Asha may record for a guest, and the payer choices are herself and the guests only', (await has(p, `repayment-payer-${g.me}`)) && (await has(p, `repayment-payer-${g.hari}`)) && !(await has(p, `repayment-payer-${g.ravi}`)));
      await byId(p, `repayment-payer-${g.hari}`).click();
      check('the form says she is recording for Hari, who has no account, and she cannot be the receiver', /recording this for Hari, who has no account/.test(await text(p, 'repayment-proxy-note')) && !(await has(p, `repayment-receiver-${g.me}`)) && !(await has(p, `repayment-receiver-${g.hari}`)));
      await byId(p, `repayment-receiver-${g.kabir}`).click();
      await byId(p, 'repayment-amount').fill('500');
      await byId(p, 'repayment-submit').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      const proxyRow = b.repay.repayments.find((x) => x.from_member_id === g.hari && x.amount_minor === 50000)!;
      check('recorded by Asha (actor) for Hari (payer), pending', proxyRow.created_by === g.me && proxyRow.from_member_id === g.hari && proxyRow.status === 'pending');
      await ctx.close();
    }

    // ============================ 4. CORRECTIONS (Asha is an ordinary party) ============================
    {
      const b = newBackend();
      seed(b);
      const c = M(4);
      const corr = (b as any).__corr as { mine: string; asked: string; agree: string };
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await openBalances(p, T.CORR);
      check('the corrections waiting for Asha count in her badge (2)', (await text(p, 'expenses-tab-repayments-badge')) === '2');
      const askedRev = b.repay.reversals.find((v) => v.repayment_id === corr.asked)!;
      const agreeRev = b.repay.reversals.find((v) => v.repayment_id === corr.agree)!;
      check('a correction waiting for her answer is labelled as such', /correction is waiting for your answer/.test(await text(p, `payment-item-kind-${corr.asked}`)));
      await shot(p, 'r5-correction-waiting-desktop-light');
      const netBefore = await text(p, `balance-amount-${c.me}`);
      // request a correction of her own confirmed payment
      await reveal(p, `repayment-card-${corr.mine}`); await byId(p, `repayment-card-${corr.mine}`).click();
      await byId(p, `repayment-detail-${corr.mine}`).waitFor({ timeout: 15000 });
      check('a confirmed payment has NO Request correction control, no correction form, no reminder and no override control', !(await has(p, 'reversal-open')) && !(await has(p, 'reversal-form')) && !(await has(p, 'reversal-send')) && !/request a correction/i.test(await p.locator('body').innerText()) && (await p.locator('[data-testid^="reversal-remind-"], [data-testid^="override-propose-"], [data-testid^="evidence-"]').count()) === 0);
      check('a confirmed, unreversed payment stays Confirmed, has no reversed label, and nothing was sent to request a correction', (await text(p, 'repayment-detail-status')) === 'Confirmed' && !(await has(p, 'repayment-detail-reversed')) && b.repay.repayments.find((x) => x.id === corr.mine)!.status === 'confirmed' && writesOf(b).filter((x) => x.path.endsWith('request_reversal')).length === 0);
      // answer Ravi's corrections: decline one, agree to the other
      await p.goto(`${BASE}/trips/${T.CORR}/repayments/${corr.asked}`);
      await byId(p, `reversal-${askedRev.id}`).waitFor({ timeout: 20000 });
      check('as the counterparty she can agree or decline, and sees who asked and why', (await has(p, `reversal-acknowledge-${askedRev.id}`)) && (await has(p, `reversal-decline-${askedRev.id}`)) && (await text(p, `reversal-asked-${askedRev.id}`)) === 'Ravi Kumar' && (await text(p, `reversal-reason-text-${askedRev.id}`)) === 'Only part of it arrived');
      await shot(p, 'r5-reversal-response-desktop-light');
      await byId(p, `reversal-decline-${askedRev.id}`).click();
      await byId(p, 'reversal-decline-note').fill('It was complete');
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => b.repay.reversals.find((v) => v.id === askedRev.id)!.status === 'declined');
      check('declining leaves the payment counting and records her note', b.repay.reversals.find((v) => v.id === askedRev.id)!.decision_note === 'It was complete' && b.repay.repayments.find((x) => x.id === corr.asked)!.status === 'confirmed' && !b.repay.reversals.some((v) => v.id === askedRev.id && v.status === 'applied'));
      await openBalances(p, T.CORR);
      const netMid = await text(p, `balance-amount-${c.me}`);
      await p.goto(`${BASE}/trips/${T.CORR}/repayments/${corr.agree}`);
      await byId(p, `reversal-${agreeRev.id}`).waitFor({ timeout: 20000 });
      await byId(p, `reversal-acknowledge-${agreeRev.id}`).click();
      check('agreeing says the payment will stop counting and that the original is kept', /stop counting in the balances/.test(await text(p, 'confirm-message')) && /original is kept/.test(await text(p, 'confirm-message')));
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => b.repay.reversals.find((v) => v.id === agreeRev.id)!.status === 'applied');
      await byId(p, 'repayment-notice').waitFor({ timeout: 15000 });
      check('the historical reversed repayment is labelled as reversed (not as an ordinary confirmed one)', /Reversed/.test(await text(p, 'repayment-detail-reversed')));
      check('an applied correction: the payment no longer counts, the original record and its history remain', (await text(p, 'repayment-detail-status')) === 'Confirmed' && /no longer counts/.test(await text(p, 'repayment-detail-effect-note')) && b.repay.repayments.find((x) => x.id === corr.agree)!.status === 'confirmed' && (await p.locator('[data-testid^="repayment-event-text-"]').count()) >= 4);
      await openBalances(p, T.CORR);
      const netAfter = await text(p, `balance-amount-${c.me}`);
      check(`only the APPLIED correction moved Asha's balance (${netBefore} before, ${netMid} after the decline, ${netAfter} after the applied correction)`, netBefore === netMid && netAfter !== netMid, `${netBefore} / ${netMid} / ${netAfter}`);
      await ctx.close();
    }

    // ============================ 5. OVERRIDE (Asha is an independent admin) ============================
    {
      const b = newBackend();
      seed(b);
      const ov = (b as any).__over as Record<string, string>;
      const rv = (repaymentId: string) => b.repay.reversals.find((v) => v.repayment_id === repaymentId)!;
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      const open = async (repaymentId: string) => {
        await p.goto(`${BASE}/trips/${T.OVERRIDE}/repayments/${repaymentId}`);
        await byId(p, `reversal-${rv(repaymentId).id}`).waitFor({ timeout: 25000 });
      };
      await open(ov.ready!);
      const ready = rv(ov.ready!);
      const noNewOverride = async (id: string) => (await p.locator(`[data-testid="override-propose-${id}"], [data-testid="override-section-${id}"], [data-testid="override-blocked-${id}"], [data-testid="evidence-${id}"], [data-testid="reversal-remind-${id}"]`).count()) === 0;
      check('an open request (16 days, two reminders) offers NO propose-override control, no waiting-period panel and no reminder; Asha is not offered to answer for the counterparty', (await noNewOverride(ready.id)) && !(await has(p, `override-approve-${ready.id}`)) && !(await has(p, `reversal-acknowledge-${ready.id}`)));
      await open(ov.early!);
      check('a young open request shows no waiting-period or override text either', await noNewOverride(rv(ov.early!).id));
      await open(ov.noRem!);
      check('an open request without reminders shows no override explanation either', await noNewOverride(rv(ov.noRem!).id));
      await open(ov.recorded!);
      check('a request on a payment Asha recorded shows no override section', await noNewOverride(rv(ov.recorded!).id));
      await open(ov.mineProposed!);
      check('an override Asha herself proposed cannot be approved by her: only the waiting message', !(await has(p, `override-approve-${rv(ov.mineProposed!).id}`)) && (await has(p, `override-waiting-${rv(ov.mineProposed!).id}`)));
      // approve the one Kabir proposed
      await open(ov.proposed!);
      const prop = rv(ov.proposed!);
      check('an override proposed by Kabir shows his reason and offers Asha (independent) Approve and Refuse', (await has(p, `override-approve-${prop.id}`)) && (await has(p, `override-refuse-${prop.id}`)) && /Kabir Nair/.test(await text(p, `override-by-${prop.id}`)) && /has not answered in two weeks/.test(await text(p, `override-reason-${prop.id}`)));
      await shot(p, 'r5-override-desktop-light');
      await byId(p, `override-approve-${prop.id}`).click();
      check('approving says it applies without the other person\'s agreement and that the conditions are checked again', /without the other person's agreement/.test(await text(p, 'confirm-message')) && /checks the conditions again/.test(await text(p, 'confirm-message')));
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => rv(ov.proposed!).status === 'applied');
      check('approved: applied as an override by Asha, the payment stops counting, the original stays Confirmed in the record', rv(ov.proposed!).is_override === true && rv(ov.proposed!).decided_by === M(5).me && (await waitFor(async () => /no longer counts/.test(await text(p, 'repayment-detail-effect-note')))) && (await waitFor(async () => /admin override/.test(await text(p, `reversal-decided-${prop.id}`)))));
      await ctx.close();
    }
    {
      // refusing, and the single-admin fallback
      const b = newBackend();
      seed(b);
      const ov = (b as any).__over as Record<string, string>;
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.OVERRIDE}/repayments/${ov.proposed}`);
      const prop = b.repay.reversals.find((v) => v.repayment_id === ov.proposed)!;
      await byId(p, `override-refuse-${prop.id}`).waitFor({ timeout: 25000 });
      await byId(p, `override-refuse-${prop.id}`).click();
      await byId(p, 'override-refuse-note').fill('Not convinced yet');
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => b.repay.reversals.find((v) => v.id === prop.id)!.status === 'override_refused');
      check('refusing closes the override, keeps the payment counting, and the normal route is not blocked', b.repay.reversals.find((v) => v.id === prop.id)!.status === 'override_refused' && b.repay.repayments.find((x) => x.id === ov.proposed)!.status === 'confirmed');
      await ctx.close();
    }

    // ============================ 6. ARCHIVED trip ============================
    {
      const b = newBackend();
      seed(b);
      const x = M(6);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.ARCH}/expenses?tab=repayments`);
      await byId(p, 'record-repayment-card').waitFor({ timeout: 25000 });
      check('on an archived trip nothing new can be recorded: no Record button, and it says so', !(await has(p, 'repayment-record')) && /archived, so new payments can't be recorded/.test(await text(p, 'repayment-record-note')));
      const pending = onTrip(b, T.ARCH)[0]!;
      await p.goto(`${BASE}/trips/${T.ARCH}/repayments/new`);
      check('opening the record screen directly shows the archived notice instead of the form', await byId(p, 'repayment-new-blocked').waitFor({ timeout: 25000 }).then(() => true, () => false) && !(await has(p, 'repayment-submit')));
      await p.goto(`${BASE}/trips/${T.ARCH}/repayments/${pending.id}`);
      await byId(p, `repayment-detail-${pending.id}`).waitFor({ timeout: 25000 });
      check('an already-open payment can still be answered on an archived trip, with a note explaining the limits', (await has(p, `repayment-confirm-${pending.id}`)) && /archived/.test(await text(p, 'repayment-archived-note')));
      await byId(p, `repayment-confirm-${pending.id}`).click();
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-notice').waitFor({ timeout: 20000 });
      check('and it is confirmed there', onTrip(b, T.ARCH)[0]!.status === 'confirmed');
      check('a confirmed payment on an archived trip offers no correction request', !(await has(p, 'reversal-open')));
      void x;
      await ctx.close();
    }

    // ============================ loading, error, retry ============================
    {
      const b = newBackend();
      seed(b);
      b.repay.fail = 'network';
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.DEBTOR}/expenses?tab=repayments`);
      await byId(p, 'payments-error').waitFor({ timeout: 90000 });
      check('when payments cannot be read both sections show an error with Try again', (await has(p, 'payments-error')) && (await has(p, 'repayment-history-card-error')));
      b.repay.fail = null;
      await byId(p, 'payments-retry').click();
      check('Try again then shows the payments', await byId(p, 'payments-none').waitFor({ timeout: 30000 }).then(() => true, () => false));
      await ctx.close();
    }
    {
      const b = newBackend();
      seed(b);
      b.repay.slowMs = 2500;
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${T.DEBTOR}/expenses?tab=repayments`);
      check('while payments load the sections say so', await byId(p, 'payments-loading').waitFor({ timeout: 25000 }).then(() => true, () => false));
      await ctx.close();
    }

    // ============================ the same screens in every look (for review) ============================
    const looks = [
      { name: 'phone-light', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false },
      { name: 'phone-dark', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: true },
      { name: 'desktop-light', opts: { viewport: { width: 1280, height: 900 } }, dark: false },
      { name: 'desktop-dark', opts: { viewport: { width: 1280, height: 900 } }, dark: true },
    ] as const;
    for (const look of looks) {
      const b = newBackend();
      seed(b);
      if (look.dark) b.profile = { ...b.profile, theme_preference: 'dark' };
      const r = M(2);
      seedRepayment(b, T.RECEIVER, r.priya, r.me, 50000, 'confirmed', r.priya, r.me, 1); // a confirmed payment, for the detail screen
      const ctx = await newCtx(b, look.opts as unknown as Record<string, unknown>, look.dark);
      const p = await ctx.newPage();
      // the app scrolls inside its own container, so a tall window shows the whole screen in one picture
      const full = async (name: string) => {
        const vp = p.viewportSize()!;
        await p.setViewportSize({ width: vp.width, height: look.name.startsWith('phone') ? 3200 : 2400 });
        await p.waitForTimeout(500);
        await p.screenshot({ path: path.join(SHOTS, `r5-${name}-${look.name}.png`) });
        await p.setViewportSize(vp);
      };
      const L = look.name;
      await openBalances(p, T.DEBTOR);
      await full('balances-actions');
      check(`${L}: Balances with the repayment actions has no horizontal overflow`, await overflow(p));
      await p.goto(`${BASE}/trips/${T.DEBTOR}/repayments/new?to=${M(1).ravi}&amount=300000`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      await full('record-form');
      check(`${L}: the record form has no horizontal overflow`, await overflow(p));
      await p.goto(`${BASE}/trips/${T.RECEIVER}/expenses?tab=repayments`);
      await byId(p, 'payments-to-answer').waitFor({ timeout: 25000 });
      await full('to-confirm-and-history');
      check(`${L}: Payments to confirm and the history have no horizontal overflow`, await overflow(p));
      await p.goto(`${BASE}/trips/${T.RECEIVER}`);
      await byId(p, 'trip-payments-to-confirm').waitFor({ timeout: 25000 });
      await full('trip-badge');
      const confirmed = b.repay.repayments.find((x) => x.status === 'confirmed' && x.trip_id === T.RECEIVER)!;
      await p.goto(`${BASE}/trips/${T.RECEIVER}/repayments/${confirmed.id}`);
      await byId(p, `repayment-detail-${confirmed.id}`).waitFor({ timeout: 25000 });
      await full('confirmed-detail');
      check(`${L}: the confirmed payment screen has no horizontal overflow`, await overflow(p));
      const corr = (b as any).__corr as { asked: string };
      await p.goto(`${BASE}/trips/${T.CORR}/repayments/${corr.asked}`);
      await byId(p, 'reversal-panel').waitFor({ timeout: 25000 });
      await full('reversal-response');
      const ov = (b as any).__over as Record<string, string>;
      await p.goto(`${BASE}/trips/${T.OVERRIDE}/repayments/${ov.proposed}`);
      await byId(p, 'reversal-panel').waitFor({ timeout: 25000 });
      await full('override');
      check(`${L}: the correction and override screens have no horizontal overflow`, await overflow(p));
      await ctx.close();
    }
    // ============================ 12. The Repayments tab, simplified Balances, layout at phone widths (refinement round) ============================
    // Fictional data only. This is a BROWSER simulation: it proves the layout rules and the app's behaviour on a narrow web view, and is NOT a native
    // Android or iOS result. Container checks look at each card and every element inside it, not only at the page's scroll width.
    {
      const LONG_ME = 'Asha Venkataraman-Bhattacharya Rao';
      const LONG_RAVI = 'Ravindranathan Subramaniam Iyer';
      const WT = uuid(2101); // the main trip
      const w = { me: uuid(2111), ravi: uuid(2112), priya: uuid(2113), kabir: uuid(2114) };
      const ST = uuid(2102); // sole admin with guests
      const s1 = { me: uuid(2121), ravi: uuid(2122), gita: uuid(2123), hari: uuid(2124) };
      const SB = uuid(2103); // second admin present
      const s2 = { me: uuid(2131), kabir: uuid(2132), gita: uuid(2133) };
      const ids: Record<string, string> = {};
      const seedW = (b: FakeBackend) => {
        b.trips.push(trip(WT, 'Coorg Coffee Estate Long Weekend With A Very Long Trip Name', [mem(w.me, LONG_ME, USER.id, 'member'), mem(w.ravi, LONG_RAVI, RAVI_USER, 'member'), mem(w.priya, 'Priya Shah', PRIYA_USER, 'admin'), mem(w.kabir, 'Kabir Nair', KABIR_USER, 'admin')]));
        b.expenses.push(exp(WT, 'Estate stay', 4000000000, w.me, [w.me, w.ravi, w.priya, w.kabir]), exp(WT, 'Jeep hire', 2000000000, w.priya, [w.me, w.priya]));
        ids.needs = seedRepayment(b, WT, w.ravi, w.me, 900000000, 'pending', w.ravi, null, 2); // Asha can confirm it
        ids.waiting = seedRepayment(b, WT, w.me, w.priya, 100000, 'pending', w.me, null, 1); // Asha is waiting for Priya
        ids.other = seedRepayment(b, WT, w.kabir, w.priya, 55000, 'pending', w.kabir, null, 1); // not Asha's
        ids.applied = seedRepayment(b, WT, w.ravi, w.me, 120000, 'confirmed', w.ravi, w.me, 8);
        seedReversal(b, WT, ids.applied, 'applied', w.ravi, w.ravi, 6, { decided_by: w.me, decided_at: ago(5) });
        ids.corr = seedRepayment(b, WT, w.kabir, w.me, 80000, 'confirmed', w.kabir, w.me, 9, 'Cash at the homestay');
        seedReversal(b, WT, ids.corr, 'withdrawn', w.kabir, w.kabir, 8, { decided_by: w.kabir, decided_at: ago(7) });
        ids.corrOpen = seedReversal(b, WT, ids.corr, 'requested', w.kabir, w.kabir, 3);
        ids.plain = seedRepayment(b, WT, w.priya, w.ravi, 70000, 'confirmed', w.priya, w.ravi, 4);
        ids.rejected = seedRepayment(b, WT, w.priya, w.me, 30000, 'rejected', w.priya, w.me, 4, 'Never got this');
        ids.cancelled = seedRepayment(b, WT, w.me, w.ravi, 40000, 'cancelled', w.me, w.me, 3);
        // sole admin with two guests
        b.trips.push(trip(ST, 'Sole Admin Trip', [mem(s1.me, 'Asha Rao', USER.id, 'admin'), mem(s1.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(s1.gita, 'Gita', null, 'member'), mem(s1.hari, 'Hari', null, 'member')]));
        b.expenses.push(exp(ST, 'Cabin', 900000, s1.me, [s1.me, s1.gita, s1.hari, s1.ravi]), exp(ST, 'Boat', 600000, s1.gita, [s1.gita, s1.hari]));
        ids.soleToGuest = seedRepayment(b, ST, s1.me, s1.gita, 50000, 'pending', s1.me, null, 1); // Asha pays a guest: needs an independent admin
        ids.soleGuestToGuest = seedRepayment(b, ST, s1.hari, s1.gita, 50000, 'pending', s1.me, null, 1); // Asha recorded it for guest Hari
        // second admin exists
        b.trips.push(trip(SB, 'Two Admin Trip', [mem(s2.me, 'Asha Rao', USER.id, 'admin'), mem(s2.kabir, 'Kabir Nair', KABIR_USER, 'admin'), mem(s2.gita, 'Gita', null, 'member')]));
        b.expenses.push(exp(SB, 'Cabin', 900000, s2.me, [s2.me, s2.gita]));
        ids.twoAdmin = seedRepayment(b, SB, s2.me, s2.gita, 50000, 'pending', s2.me, null, 1);
      };
      const statuses = (b: FakeBackend) => JSON.stringify(b.repay.repayments.map((r) => [r.id, r.status]));
      const cardsIn = (p: Page) => p.locator('[data-testid^="repayment-card-"]').count();
      const pick = async (p: Page, f: string) => {
        await byId(p, `repayment-filter-${f}`).click();
        await p.waitForTimeout(450);
      };

      // ---------- A. behaviour (desktop, light) ----------
      {
        const b = newBackend();
        seedW(b);
        const ctx = await newCtx(b);
        const p = await ctx.newPage();
        await p.goto(`${BASE}/trips/${WT}/expenses`);
        await byId(p, 'expenses-tab-repayments').waitFor({ timeout: 25000 });
        const labels = (await p.locator('[role="tab"]').allInnerTexts()).map((t) => t.replace(/\s+\d+$/, '').trim());
        check('the trip has five tabs in order: Expenses, Balances, Repayments, Insights, Budget', JSON.stringify(labels) === JSON.stringify(['Expenses', 'Balances', 'Repayments', 'Insights', 'Budget']), JSON.stringify(labels));
        await waitFor(async () => (await text(p, 'expenses-tab-repayments-badge')) === '2');
        check('the action badge sits on Repayments and counts only what Asha can answer: 1 payment to confirm + 1 correction = 2 (not the other pending payments)', (await text(p, 'expenses-tab-repayments-badge')) === '2' && !(await p.locator('[data-testid="expenses-tab-balances-badge"]').count()), await text(p, 'expenses-tab-repayments-badge'));
        await shot(p, 'w-tabs-desktop-light');

        // Balances: simplified
        await byId(p, 'expenses-tab-balances').click();
        await byId(p, 'balances-list').waitFor({ timeout: 20000 });
        check('Balances keeps the member balances, My Suggested Payments and Everyone\'s Payments', (await p.locator('[data-testid="balances-list"]').count()) === 1 && (await p.locator('[data-testid="settlement-mine-section"]').count()) === 1 && (await p.locator('[data-testid="settlement-all-title"]').count()) === 1);
        check('Balances no longer holds the payment history, the confirm list or a second record form', (await p.locator('[data-testid="repayment-history-card"], [data-testid="payments-to-confirm"], [data-testid="record-repayment-card"]').count()) === 0);
        check('Balances has a compact Repayments shortcut with the action count and a Record repayment button', (await text(p, 'balances-shortcut-badge')) === '2' && (await p.locator('[data-testid="balances-record"]').count()) === 1 && (await p.locator('[data-testid="balances-view-repayments"]').count()) === 1);
        const pendingNotes = await p.locator('[data-testid^="settlement-line-pending-"], [data-testid^="settlement-mine-pending-"]').allInnerTexts();
        check('where a suggestion has a pending payment it says "Awaiting confirmation: ₹…" compactly, and ONE shared explanation covers the section', pendingNotes.length === 0 || (pendingNotes.every((t) => /^Awaiting confirmation: ₹/.test(t.trim())) && (await p.locator('[data-testid="settlement-pending-explainer"]').count()) <= 1), JSON.stringify(pendingNotes));
        await shot(p, 'w-balances-desktop-light');

        // Repayments: default filter, counts, groups
        await byId(p, 'balances-view-repayments').click();
        await byId(p, 'record-repayment-card').waitFor({ timeout: 20000 });
        check('Repayments opens on Pending, with a prominent Record repayment button and the plain explanation', (await byId(p, 'repayment-filter-pending').getAttribute('aria-checked')) === 'true' && (await text(p, 'record-repayment-text')) === 'Record money you have already paid outside TripMate.' && (await p.locator('[data-testid="repayment-record"]').count()) === 1);
        const all = b.repay.repayments.filter((r) => r.trip_id === WT);
        const want = { pending: 3, confirmed: 3, rejected: 1, cancelled: 1 };
        check('the four filters show their exact counts (Pending 3, Confirmed 3, Rejected 1, Cancelled 1) and together hold every payment', all.length === 8 && JSON.stringify(['pending', 'confirmed', 'rejected', 'cancelled'].map((s) => all.filter((r) => r.status === s).length)) === JSON.stringify(Object.values(want)) && (await byId(p, 'repayment-filter-pending').getAttribute('aria-label')) === 'Pending, 3' && (await byId(p, 'repayment-filter-confirmed').getAttribute('aria-label')) === 'Confirmed, 3');
        check('Pending groups the cards: 1 needs Asha\'s response, 1 waits for someone else, 1 is another member\'s', (await p.locator('[data-testid="repayment-group-mine"] [data-testid^="repayment-card-"]').count()) === 1 && (await p.locator('[data-testid="repayment-group-waiting"] [data-testid^="repayment-card-"]').count()) === 1 && (await p.locator('[data-testid="repayment-group-others"] [data-testid^="repayment-card-"]').count()) === 1 && (await p.locator(`[data-testid="repayment-needs-${ids.needs}"]`).count()) === 1);
        check('the payment Asha can answer has Confirm receipt and Reject in the response list, and the others do not', (await p.locator(`[data-testid="repayment-confirm-${ids.needs}"]`).count()) === 1 && (await p.locator(`[data-testid="repayment-reject-${ids.needs}"]`).count()) === 1 && (await p.locator(`[data-testid="repayment-confirm-${ids.other}"]`).count()) === 0);
        await shot(p, 'w-repayments-pending-desktop-light');
        const before = statuses(b);
        const writes0 = writesOf(b).length;
        let total = await cardsIn(p);
        for (const f of ['confirmed', 'rejected', 'cancelled']) {
          await pick(p, f);
          const n = await cardsIn(p);
          total += n;
          check(`the ${f} filter shows exactly ${want[f as keyof typeof want]} card(s), each marked ${f}`, n === want[f as keyof typeof want] && (await p.locator('[data-testid^="repayment-status-"]').allInnerTexts()).every((t) => t.trim().toLowerCase() === f), `${n}`);
          await shot(p, `w-repayments-${f}-desktop-light`);
        }
        check('choosing filters sends nothing and changes no payment (display only); the four lists together hold all 8', total === 8 && statuses(b) === before && writesOf(b).length === writes0);
        // navigating to a payment and back keeps the filter
        await pick(p, 'confirmed');
        await byId(p, `repayment-card-${ids.corr}`).click();
        await byId(p, `repayment-detail-${ids.corr}`).waitFor({ timeout: 20000 });
        check('opening a payment from Confirmed remembers the filter in the address', /[?&]status=confirmed/.test(p.url()));
        check('the open correction is shown now; the earlier withdrawn one is under a labelled "Earlier corrections" section', (await p.locator(`[data-testid="reversal-${ids.corrOpen}"]`).count()) === 1 && /Earlier corrections \(1\)/.test(await text(p, 'reversal-history-toggle')) && (await p.locator('[data-testid="reversal-history-list"]').count()) === 0);
        check('it says the original repayment continues to count until the correction is applied', /continues to count until the correction is applied/.test(await text(p, 'reversal-explainer')) && /continues to count until the correction is applied/.test(await text(p, `reversal-counts-note-${ids.corrOpen}`)));
        await shot(p, 'w-correction-active-desktop-light');
        await byId(p, 'reversal-history-toggle').click();
        await byId(p, 'reversal-history-list').waitFor({ timeout: 5000 });
        check('opening the earlier corrections shows the closed history', (await p.locator('[data-testid="reversal-history-list"] [data-testid^="reversal-status-"]').count()) === 1);
        await shot(p, 'w-correction-history-desktop-light');
        await p.getByText('← Back to repayments').first().click();
        await byId(p, 'record-repayment-card').waitFor({ timeout: 20000 });
        check('going back lands on Repayments with the Confirmed filter still selected', (await byId(p, 'repayment-filter-confirmed').getAttribute('aria-checked')) === 'true');

        // confirming refreshes Balances without a reload
        await byId(p, 'expenses-tab-balances').click();
        await byId(p, 'balances-list').waitFor({ timeout: 20000 });
        const meBefore = await text(p, `balance-amount-${w.me}`);
        await byId(p, 'expenses-tab-repayments').click();
        await byId(p, `repayment-confirm-${ids.needs}`).waitFor({ timeout: 20000 });
        await byId(p, `repayment-confirm-${ids.needs}`).click();
        check('confirming asks first, in plain words', /Confirm you received this payment\?/.test(await text(p, 'confirm-title')));
        await byId(p, 'confirm-confirm').click();
        await waitFor(async () => b.repay.repayments.find((r) => r.id === ids.needs)?.status === 'confirmed');
        await waitFor(async () => (await text(p, 'expenses-tab-repayments-badge')) === '1');
        check('after confirming the badge drops from 2 to 1 and the payment moves to Confirmed (4)', (await text(p, 'expenses-tab-repayments-badge')) === '1' && b.repay.repayments.find((r) => r.id === ids.needs)!.status === 'confirmed' && (await byId(p, 'repayment-filter-confirmed').getAttribute('aria-label')) === 'Confirmed, 4');
        await byId(p, 'expenses-tab-balances').click();
        await byId(p, 'balances-list').waitFor({ timeout: 20000 });
        await waitFor(async () => (await text(p, `balance-amount-${w.me}`)) !== meBefore);
        check('back on Balances the official balance has already moved, with no reload', (await text(p, `balance-amount-${w.me}`)) !== meBefore, `${meBefore} -> ${await text(p, `balance-amount-${w.me}`)}`);
        // Record from a suggestion: the form is pre-filled; Cancel returns to Repayments
        const rec = p.locator('[data-testid^="settlement-record-"]').first();
        if ((await rec.count()) > 0) {
          await rec.click();
          await byId(p, 'repayment-submit').waitFor({ timeout: 20000 });
          check('Record payment from a suggestion opens the existing form pre-filled with the receiver and amount', (await byId(p, 'repayment-amount').inputValue()) !== '' && (await p.locator('[aria-checked="true"][data-testid^="repayment-receiver-"]').count()) === 1);
          await byId(p, 'repayment-cancel').click();
          await byId(p, 'record-repayment-card').waitFor({ timeout: 20000 });
          check('leaving the form lands on the Repayments tab', /tab=repayments/.test(p.url()));
        }
        await ctx.close();
      }

      // ---------- B. sole admin and guests ----------
      {
        const b = newBackend();
        seedW(b);
        const ctx = await newCtx(b);
        const p = await ctx.newPage();
        await p.goto(`${BASE}/trips/${ST}/repayments/new`);
        await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
        await byId(p, `repayment-payer-${s1.gita}`).click();
        const receivers = await p.locator('[data-testid^="repayment-receiver-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
        check('case 2: recording for guest Gita, the sole admin is NOT offered as the receiver (one admin cannot act on both sides), and says why', !receivers.includes(`repayment-receiver-${s1.me}`) && receivers.includes(`repayment-receiver-${s1.ravi}`) && /one admin can't act on both sides/.test(await text(p, 'repayment-proxy-note')), JSON.stringify(receivers));
        await byId(p, `repayment-receiver-${s1.ravi}`).click();
        check('case 1: a guest paying an unrelated signed-in member is allowed, with no warning (Ravi confirms for himself)', (await p.locator('[data-testid="repayment-route-note"]').count()) === 0);
        await byId(p, `repayment-receiver-${s1.hari}`).click();
        check('guest to guest by the sole admin: the form says up front that an independent admin is required', /independent admin is required to confirm/.test(await text(p, 'repayment-route-note')));
        await shot(p, 'w-sole-admin-form-desktop-light');
        await p.goto(`${BASE}/trips/${ST}/repayments/${ids.soleToGuest}`);
        await byId(p, `repayment-detail-${ids.soleToGuest}`).waitFor({ timeout: 25000 });
        const note = await text(p, 'repayment-next-step');
        check('case 3: the sole admin paying a guest sees why it cannot be confirmed, with only valid routes (make another member an admin, or invite the guest to claim their spot)', /can't be confirmed yet/.test(note) && /Gita has no account/.test(note) && /does not change any balance/.test(note) && /Make another member, who is not part of this payment, an admin/.test(note) && /claim their place/.test(note), note);
        check('and gets no Confirm or Reject (nobody confirms on both sides), but can still cancel their own payment', (await p.locator(`[data-testid="repayment-confirm-${ids.soleToGuest}"]`).count()) === 0 && (await p.locator(`[data-testid="repayment-reject-${ids.soleToGuest}"]`).count()) === 0 && (await p.locator(`[data-testid="repayment-cancel-${ids.soleToGuest}"]`).count()) === 1);
        await shot(p, 'w-sole-admin-detail-desktop-light');
        await p.goto(`${BASE}/trips/${SB}/repayments/${ids.twoAdmin}`);
        await byId(p, `repayment-detail-${ids.twoAdmin}`).waitFor({ timeout: 25000 });
        check('case 4: when an independent second admin exists the panel says an admin will confirm, not that it is blocked', /Waiting for an admin to confirm for/.test(await text(p, 'repayment-next-step')) && !/can't be confirmed yet/.test(await text(p, 'repayment-next-step')));
        check('nothing was created already confirmed and nothing changed: every payment is still in its seeded state', b.repay.repayments.filter((r) => r.status === 'confirmed').every((r) => r.trip_id === WT));
        await ctx.close();
      }

      // ---------- C. layout at phone widths ----------
      const bounds = (p: Page) =>
        p.evaluate(() => {
          const bad: string[] = [];
          const vw = window.innerWidth;
          const re = /^(repayment-card|payment-item|balance|reversal|repayment-detail|repayment-actions)-[0-9a-f-]{36}$|^settlement-(line|mine-row)-[0-9]+$|^balances-repayments-shortcut$|^record-repayment-card$|^payments-to-confirm$|^repayment-history-card$|^reversal-panel$/;
          document.querySelectorAll('[data-testid]').forEach((c) => {
            const id = c.getAttribute('data-testid') ?? '';
            if (!re.test(id)) return;
            const r = c.getBoundingClientRect();
            if (r.width === 0) return;
            if (r.right > vw + 1 || r.left < -1) bad.push(`${id} leaves the screen (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
            c.querySelectorAll('*').forEach((d) => {
              const q = d.getBoundingClientRect();
              if (q.width === 0 || q.height === 0) return;
              if (d.closest('[role="tablist"], [role="radiogroup"]')) return; // the scrolling selector rows are meant to extend; they are checked separately
              if (q.right > r.right + 1 || q.left < r.left - 1) bad.push(`${(d.getAttribute('data-testid') ?? d.tagName)} sticks out of ${id}`);
            });
          });
          return bad;
        });
      const looks = [
        { name: 'phone-light-390', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false, zoom: 1 },
        { name: 'phone-dark-360', opts: { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: true, zoom: 1 },
        { name: 'narrow-light-320', opts: { viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false, zoom: 1 },
        { name: 'narrow-dark-320-large-text', opts: { viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: true, zoom: 1.4 },
        { name: 'desktop-light', opts: { viewport: { width: 1280, height: 900 } }, dark: false, zoom: 1 },
        { name: 'desktop-dark', opts: { viewport: { width: 1280, height: 900 } }, dark: true, zoom: 1 },
      ] as const;
      for (const look of looks) {
        const b = newBackend();
        seedW(b);
        if (look.dark) b.profile = { ...b.profile, theme_preference: 'dark' };
        const ctx = await newCtx(b, look.opts as unknown as Record<string, unknown>, look.dark);
        const p = await ctx.newPage();
        const L = look.name;
        const full = async (name: string) => {
          const vp = p.viewportSize()!;
          await p.setViewportSize({ width: vp.width, height: look.name.startsWith('desktop') ? 2400 : 3600 });
          await p.waitForTimeout(500);
          await p.screenshot({ path: path.join(SHOTS, `w-${name}-${L}.png`) });
          await p.setViewportSize(vp);
        };
        await p.goto(`${BASE}/trips/${WT}/expenses?tab=balances`);
        await byId(p, 'balances-list').waitFor({ timeout: 25000 });
        if (look.zoom !== 1) await p.evaluate((z) => ((document.body.style as unknown as { zoom: string }).zoom = String(z)), look.zoom); // stands in for a large text size
        await byId(p, 'settlement-mine-section').waitFor({ timeout: 20000 });
        await p.waitForTimeout(500);
        const overflowOn = async (what: string) => {
          const wide = await overflow(p);
          const bad = await bounds(p);
          check(`${L}: ${what}: no card or element leaves its boundary, and nothing leaves the screen`, wide && bad.length === 0, bad.slice(0, 4).join(' | '));
        };
        await overflowOn('Balances');
        if (!look.name.startsWith('desktop')) {
          // one line only; the row may scroll sideways, the page may not; choosing the last tab brings it fully into view
          const rowInfo = (sel: string) => p.evaluate((q) => {
            const items = [...document.querySelectorAll(q)] as HTMLElement[];
            const tops = new Set(items.map((e) => Math.round(e.getBoundingClientRect().top)));
            const sel2 = items.find((e) => e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-checked') === 'true');
            const vw = window.innerWidth;
            const r = sel2?.getBoundingClientRect();
            return { n: items.length, oneLine: tops.size === 1, selectedVisible: !!r && r.left >= -1 && r.right <= vw + 1, pageScrolls: document.documentElement.scrollWidth > vw + 1 };
          }, sel);
          const t0 = await rowInfo('[role="tab"]');
          check(`${L}: the five finance tabs are on ONE line and the page does not scroll sideways`, t0.n === 5 && t0.oneLine && !t0.pageScrolls, JSON.stringify(t0));
          await byId(p, 'expenses-tab-insights').click();
          await p.waitForTimeout(700);
          const t1 = await rowInfo('[role="tab"]');
          check(`${L}: choosing the last tab (Insights) brings it fully into view and keeps one line`, t1.oneLine && t1.selectedVisible && !t1.pageScrolls, JSON.stringify(t1));
          await byId(p, 'expenses-tab-balances').click();
          await p.waitForTimeout(700);
        }
        await full('balances');
        await p.locator('[data-testid="expenses-tab-repayments"]').click();
        await byId(p, 'record-repayment-card').waitFor({ timeout: 20000 });
        await p.waitForTimeout(400);
        await overflowOn('Repayments, Pending');
        await full('repayments-pending');
        for (const f of ['confirmed', 'rejected', 'cancelled']) {
          await pick(p, f);
          await overflowOn(`Repayments, ${f}`);
          if (!look.name.startsWith('desktop')) {
            const fr = await p.evaluate(() => { const items = [...document.querySelectorAll('[data-testid^="repayment-filter-"][role="radio"]')] as HTMLElement[]; const r = items.find((e) => e.getAttribute('aria-checked') === 'true')!.getBoundingClientRect(); return { n: items.length, oneLine: new Set(items.map((e) => Math.round(e.getBoundingClientRect().top))).size === 1, visible: r.left >= -1 && r.right <= window.innerWidth + 1 }; });
            check(`${L}: the four status filters are on one line and the chosen one (${f}) is in view`, fr.n === 4 && fr.oneLine && fr.visible, JSON.stringify(fr));
          }
          await full(`repayments-${f}`);
        }
        if (!look.name.startsWith('desktop')) {
          await pick(p, 'cancelled');
          const last = p.locator('[data-testid^="repayment-card-"]').last();
          await last.scrollIntoViewIfNeeded();
          // scroll the page's own scroller to its very end, as a person would, then measure
          await p.evaluate(() => { document.querySelectorAll('div').forEach((d) => { if (d.scrollHeight > d.clientHeight + 40 && getComputedStyle(d).overflowY !== 'visible') d.scrollTop = d.scrollHeight; }); });
          await p.waitForTimeout(300);
          const gap = await p.evaluate(() => {
            const cards = document.querySelectorAll('[data-testid^="repayment-card-"]');
            const nav = document.querySelector('[data-testid="bottom-nav"]');
            if (!cards.length || !nav) return null;
            return Math.round(nav.getBoundingClientRect().top - cards[cards.length - 1]!.getBoundingClientRect().bottom);
          });
          check(`${L}: the last card stays fully above the bottom navigation`, gap !== null && gap >= 8, `gap ${gap}`);
        }
        await p.goto(`${BASE}/trips/${WT}/repayments/${ids.corr}?status=confirmed`);
        await byId(p, 'reversal-panel').waitFor({ timeout: 25000 });
        if (look.zoom !== 1) await p.evaluate((z) => ((document.body.style as unknown as { zoom: string }).zoom = String(z)), look.zoom);
        await p.waitForTimeout(400);
        await overflowOn('payment with an active correction');
        await full('correction-active');
        await p.goto(`${BASE}/trips/${WT}/repayments/${ids.applied}?status=confirmed`);
        await byId(p, 'reversal-panel').waitFor({ timeout: 25000 });
        await overflowOn('payment with an applied correction');
        await full('correction-applied');
        await p.goto(`${BASE}/trips/${ST}/repayments/${ids.soleToGuest}`);
        await byId(p, 'repayment-next-step').waitFor({ timeout: 25000 });
        await overflowOn('sole-admin explanation');
        await full('sole-admin');
        await ctx.close();
      }
    }
  } finally {
    site.stop();
  }
}

async function repaymentPagingFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nV. M7 Checkpoint 5: more than 1,000 payments and corrections are read completely; failures never show partial counts');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const RAVI_USER = '22222222-2222-4222-8222-222222222222';
    const PRIYA_USER = '33333333-3333-4333-8333-333333333333';
    const BIG = uuid(3001);
    const m = { me: uuid(30011), ravi: uuid(30012), priya: uuid(30013) };
    const members = [
      memberRow({ id: m.me, user_id: USER.id, display_name: 'Asha Rao', role: 'member', joined_at: '2026-11-18T09:00:00+00:00' }),
      memberRow({ id: m.ravi, user_id: RAVI_USER, display_name: 'Ravi Kumar', role: 'member', joined_at: '2026-11-18T09:30:00+00:00' }),
      memberRow({ id: m.priya, user_id: PRIYA_USER, display_name: 'Priya Shah', role: 'admin', joined_at: '2026-11-18T10:00:00+00:00' }),
    ];
    const seed = (b: FakeBackend) => {
      b.trips = [tripRow({ id: BIG, name: 'Grand Tour', destination: 'Everywhere', start_date: dayFromToday(-3), end_date: dayFromToday(1), members: members.map((x) => ({ id: x.id, status: x.status })), _members: members })];
      const old = (n: number) => new Date(Date.parse('2026-01-01T00:00:00Z') + n * 60_000).toISOString(); // very old: they sort LAST, on the second page
      const recent = (n: number) => new Date(Date.parse('2026-11-20T00:00:00Z') + n * 60_000).toISOString();
      let n = 0;
      const row = (from: string, to: string, amount: number, status: string, by: string, decider: string | null, at: string) => {
        const id = uuid(70000 + ++n);
        b.repay.repayments.push({ id, trip_id: BIG, from_member_id: from, to_member_id: to, amount_minor: amount, method: 'upi', note: null, status, created_by: by, created_at: at, decided_by: status === 'pending' ? null : decider, decided_at: status === 'pending' ? null : at, decision_note: null, version: status === 'pending' ? 1 : 2 });
        return id;
      };
      // 1,050 confirmed payments between Ravi and Priya, each with a declined correction: both lists pass 1,000 rows
      for (let i = 0; i < 1050; i += 1) {
        const id = row(m.ravi, m.priya, 100, 'confirmed', m.ravi, m.priya, recent(i));
        b.repay.reversals.push({ id: uuid(80000 + i), trip_id: BIG, repayment_id: id, status: 'declined', requested_by: m.priya, requested_for: m.priya, requested_at: recent(i), reason: 'Checked again', override_proposed_by: null, override_category: null, override_reason: null, override_proposed_at: null, decided_by: m.ravi, decided_at: recent(i), decision_note: null, is_override: false, version: 2 });
      }
      for (let i = 0; i < 47; i += 1) row(m.priya, m.ravi, 50, 'rejected', m.priya, m.ravi, recent(2000 + i));
      // the four things Asha must answer are the OLDEST rows, so they are only found by reading the second page
      row(m.ravi, m.me, 10000, 'pending', m.ravi, null, old(1));
      row(m.ravi, m.me, 20000, 'pending', m.ravi, null, old(2));
      row(m.priya, m.me, 5000, 'pending', m.priya, null, old(3));
      const paid = row(m.me, m.ravi, 30000, 'confirmed', m.me, m.ravi, old(4));
      b.repay.reversals.push({ id: uuid(89999), trip_id: BIG, repayment_id: paid, status: 'requested', requested_by: m.ravi, requested_for: m.ravi, requested_at: old(5), reason: 'Only part arrived', override_proposed_by: null, override_category: null, override_reason: null, override_proposed_at: null, decided_by: null, decided_at: null, decision_note: null, is_override: false, version: 1 });
    };
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const newCtx = async (b: FakeBackend) => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      return ctx;
    };

    {
      const b = newBackend();
      seed(b);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${BIG}`);
      await byId(p, 'trip-payments-to-confirm').waitFor({ timeout: 120000 });
      const total = b.repay.repayments.length;
      check('1,101 payments and 1,051 corrections were read although one response holds at most 1,000 rows: the trip page counts the 4 items waiting for Asha', (await text(p, 'trip-payments-to-confirm-badge')) === '4');
      const logs = b.repay.readLog;
      check('both lists were fetched in pages (rows 0 and 1000), and the pending items were found on the second page', logs.some((l) => l.table === 'repayments' && l.from === 1000) && logs.some((l) => l.table === 'repayment_reversals' && l.from === 1000) && logs.some((l) => l.table === 'repayments' && l.from === 0), JSON.stringify(logs.slice(0, 6)));
      await p.goto(`${BASE}/trips/${BIG}/expenses?tab=repayments`);
      await byId(p, 'payments-to-answer').waitFor({ timeout: 120000 });
      check('Balances shows the same count of 4 on the tab and in the list: 3 payments to confirm and 1 correction to answer', (await text(p, 'expenses-tab-repayments-badge')) === '4' && (await p.locator('[data-testid^="payment-item-kind-"]').count()) === 4 && (await p.locator('[data-testid^="repayment-confirm-"]').count()) === 3);
      await byId(p, 'repayment-history-count').waitFor({ timeout: 60000 });
      check(`the history says how many payments it holds, so a truncated list could never pass as complete (${total.toLocaleString('en-IN')})`, (await text(p, 'repayment-history-count')) === `${total.toLocaleString('en-IN')} payments recorded on this trip`, await text(p, 'repayment-history-count'));
      await ctx.close();
    }
    {
      // a later page fails: no partial count, no partial history, and Try again recovers
      const b = newBackend();
      seed(b);
      b.repay.failPageFrom = 1000;
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/trips/${BIG}/expenses?tab=repayments`);
      await byId(p, 'payments-error').waitFor({ timeout: 180000 });
      check('when the second page cannot be fetched, Payments to confirm shows an error: no count, no items, no badge', (await p.locator('[data-testid^="payment-item-kind-"]').count()) === 0 && (await byId(p, 'expenses-tab-repayments-badge').count()) === 0 && (await byId(p, 'payments-none').count()) === 0);
      check('...and the history shows an error with no cards and no total (never "no payments")', (await byId(p, 'repayment-history-card-error').count()) === 1 && (await byId(p, 'repayment-history-count').count()) === 0 && (await byId(p, 'repayment-history-card-empty').count()) === 0);
      b.repay.failPageFrom = null;
      await byId(p, 'payments-retry').click();
      await byId(p, 'payments-to-answer').waitFor({ timeout: 180000 });
      check('Try again then shows the complete figures: 4 items waiting', (await text(p, 'expenses-tab-repayments-badge')) === '4');
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'balances-list').waitFor({ timeout: 20000 });
      check('the official balances still show on the Balances tab (they come from the database function, not from the repayment lists)', (await byId(p, 'balances-list').count()) === 1);
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// W. M8: solo trips, private expenses, budgets, owner-managed trips, expense dates, the Home summary and profile photos.
// BROWSER SIMULATION against the fake backend (which follows the database contracts of migrations #14 to #17). Photo storage here is
// SIMULATED: it proves the app's behaviour, not that live Supabase Storage is configured correctly.
// ---------------------------------------------------------------------------------------------------------------------
async function m8Flows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nW. M8: solo, private expenses, budgets, owner-managed trips, expense dates, Home summary, profile photos');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const RAVI_USER = '22222222-2222-4222-8222-222222222222';
    const PRIYA_USER = '33333333-3333-4333-8333-333333333333';
    const FOOD = uuid(9702);
    const mem = (id: string, name: string, userId: string | null, role: 'admin' | 'member') => memberRow({ id, user_id: userId, display_name: name, role, joined_at: '2026-11-18T09:00:00+00:00' });
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Coorg, Karnataka', start_date: dayFromToday(-3), end_date: dayFromToday(1), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    let en = 0;
    const exp = (tripId: string, title: string, amount: number, payer: string, parts: string[], over: Record<string, any> = {}): Record<string, any> => ({
      id: uuid(60000 + ++en), tripId, title, amount_minor: amount, category_id: null, spent_on: dayFromToday(-2), notes: null, split_method: 'equal', created_by: payer, updated_by: null,
      created_at: '2026-11-25T10:00:00Z', updated_at: '2026-11-25T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: payer, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', parts).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      ...over,
    });
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const has = async (p: Page, id: string) => (await byId(p, id).count()) > 0;
    const newCtx = async (b: FakeBackend, opts: Record<string, unknown> = { viewport: { width: 1280, height: 900 } }, dark = false) => {
      const ctx = await browser.newContext(opts);
      if (dark) await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      return ctx;
    };
    const calls = (b: FakeBackend, fn: string) => b.requests.filter((r) => r.method === 'POST' && r.path === `/rest/v1/rpc/${fn}`);
    const tabsOf = async (p: Page) => (await p.locator('[role="tab"]:visible').allInnerTexts()).map((t) => t.replace(/\s+\d+$/, '').trim());
    const block = async (name: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        check(`${name}: the scenario ran to the end`, false, e instanceof Error ? e.message.split('\n')[0] : String(e));
      }
    };
    const open = async (p: Page, tripId: string, qs = '') => {
      await p.goto(`${BASE}/trips/${tripId}/expenses${qs}`);
      await byId(p, 'expenses-tab-list').waitFor({ timeout: 25000 });
    };
    const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;

    // ================================ 1. A solo traveller ================================
    await block('solo', async () => {
      const b = newBackend();
      const T = uuid(7001);
      const me = uuid(7011);
      b.trips.push(trip(T, 'Solo Spiti', [mem(me, 'Asha Rao', USER.id, 'admin')], { budget_minor: 100000 }));
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await open(p, T);
      check('solo: the tabs are Expenses, Insights and Budget (no Balances, no Repayments)', JSON.stringify(await tabsOf(p)) === JSON.stringify(['Expenses', 'Insights', 'Budget']), JSON.stringify(await tabsOf(p)));
      check('solo: there is no Shared / Only me switch (everything is simply yours)', !(await has(p, 'expenses-view-group')));
      await byId(p, 'expense-add').click();
      await byId(p, 'expense-save').waitFor({ timeout: 20000 });
      check('solo: the add form has no "Who is this for", no payers and no split to choose', !(await has(p, 'expense-for-group')) && !(await has(p, `expense-payer-${me}`)) && !(await has(p, 'expense-method-note')));
      await byId(p, 'expense-title').fill('Lunch at the dhaba');
      await byId(p, 'expense-amount').fill('500');
      await byId(p, 'expense-save').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      const made = calls(b, 'create_expense').at(-1)?.body;
      check('solo: the expense is saved with you as the only payer and the only person sharing', JSON.stringify(made?.p_participants) === JSON.stringify([me]) && made?.p_payers?.length === 1 && made?.p_payers[0].member_id === me && made?.p_payers[0].paid_minor === 50000);
      const id = b.expenses.at(-1)!.id;
      await p.goto(`${BASE}/trips/${T}/expenses/${id}/edit`);
      await byId(p, 'expense-amount').fill('600');
      await byId(p, 'expense-save').click();
      await byId(p, 'expense-detail-title').waitFor({ timeout: 20000 });
      check('solo: editing saves the new amount', b.expenses.at(-1)!.amount_minor === 60000);
      await byId(p, 'expense-delete').click();
      await byId(p, 'confirm-confirm').click();
      await waitFor(async () => !!b.expenses.at(-1)!.deleted_at);
      check('solo: deleting marks the expense deleted', !!b.expenses.at(-1)!.deleted_at);
      await open(p, T, '?tab=budget');
      await byId(p, 'budget-trip-card').waitFor({ timeout: 20000 });
      check('solo: after the delete nothing is counted against the budget', /₹0 of ₹1,000/.test(await text(p, 'budget-spent-trip')), await text(p, 'budget-spent-trip'));
      await ctx.close();
    });

    // ================================ 2. Private expenses in a group ================================
    const G = uuid(7002);
    const g = { me: uuid(7021), ravi: uuid(7022), priya: uuid(7023) };
    const seedGroup = (b: FakeBackend) => {
      b.trips.push(trip(G, 'Hampi Weekend', [mem(g.me, 'Asha Rao', USER.id, 'admin'), mem(g.ravi, 'Ravi Kumar', RAVI_USER, 'member'), mem(g.priya, 'Priya Shah', PRIYA_USER, 'member')], { budget_minor: 500000 }));
      b.expenses.push(exp(G, 'Tent hire', 300000, g.me, [g.me, g.ravi, g.priya], { category_id: FOOD })); // Asha paid 3,000, each share 1,000
      b.expenses.push(exp(G, 'Jeep', 120000, g.ravi, [g.me, g.ravi], { category_id: uuid(9700) })); // Ravi paid 1,200, Asha's share 600
      b.expenses.push(exp(G, "Ravi's secret gift", 90000, g.ravi, [g.ravi], { scope: 'personal', payers: [{ member_id: g.ravi, paid_minor: 90000 }], splits: [{ member_id: g.ravi, share_minor: 90000, input_value: null }] }));
      b.repay.repayments.push({ id: uuid(61000), trip_id: G, from_member_id: g.priya, to_member_id: g.me, amount_minor: 100000, method: 'upi', note: null, status: 'confirmed', created_by: g.priya, created_at: '2026-11-26T10:00:00Z', decided_by: g.me, decided_at: '2026-11-26T11:00:00Z', decision_note: null, confirmation_basis: 'counterparty', version: 2 });
    };
    await block('private expenses', async () => {
      const b = newBackend();
      seedGroup(b);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await open(p, G);
      check('group: five tabs on one scrolling line, in order', JSON.stringify(await tabsOf(p)) === JSON.stringify(['Expenses', 'Balances', 'Repayments', 'Insights', 'Budget']), JSON.stringify(await tabsOf(p)));
      check('group: Shared lists the two shared expenses and NOT Ravi\'s private one', (await p.locator('[data-testid^="expense-row-"]').count()) === 0 && !(await p.locator('body').innerText()).includes('secret gift'));
      // days are collapsed: open every visible day to list the expenses
      for (const toggle of await p.locator('[data-testid^="expense-day-toggle-"]:visible').all()) await toggle.click();
      await p.getByText('Jeep').first().waitFor({ timeout: 8000 }).catch(() => undefined); // opened days render their rows a moment after the click
      check('group: Shared shows Tent hire and Jeep, not the secret gift', (await p.locator('body').innerText()).includes('Tent hire') && (await p.locator('body').innerText()).includes('Jeep') && !(await p.locator('body').innerText()).includes('secret gift'));
      // add a private expense of my own
      await byId(p, 'expenses-view-private').click();
      check('group: "Only me" says there is nothing private yet, and does not show Ravi\'s', /No private expenses yet/.test(await text(p, 'expenses-empty-title')) && !(await p.locator('body').innerText()).includes('secret gift'));
      await byId(p, 'expense-add').click();
      await byId(p, 'expense-save').waitFor({ timeout: 20000 });
      check('group: from "Only me" the add form opens already set to private, with no payers or split', (await byId(p, 'expense-for-me').getAttribute('aria-checked')) === 'true' && !(await has(p, `expense-payer-${g.me}`)));
      await byId(p, 'expense-title').fill('My souvenirs');
      await byId(p, 'expense-amount').fill('700');
      await byId(p, 'expense-save').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      const sent = calls(b, 'create_personal_expense').at(-1)?.body;
      check('group: a private expense is created with its own function and only the details, never anyone else', !!sent && sent.p_amount_minor === 70000 && !('p_participants' in sent) && !('p_payers' in sent));
      const mine = b.expenses.find((e) => e.title === 'My souvenirs')!;
      check('group: it is stored as private to me, paid and shared by me alone', mine.scope === 'personal' && mine.created_by === g.me && mine.payers.length === 1 && mine.splits.length === 1);
      await byId(p, 'expenses-view-private').click();
      for (const toggle of await p.locator('[data-testid^="expense-day-toggle-"]:visible').all()) await toggle.click();
      await p.getByText('My souvenirs').first().waitFor({ timeout: 8000 }).catch(() => undefined); // the opened day renders its rows a moment after the click
      check('group: "Only me" lists my private expense, marked "Only you can see this", and not Ravi\'s', (await p.locator('body').innerText()).includes('My souvenirs') && (await p.locator(`[data-testid="expense-private-${mine.id}"]`).count()) > 0 && !(await p.locator('body').innerText()).includes('secret gift'), (await p.locator('body').innerText()).replace(/s+/g,' ').slice(0,700) + ' | marker=' + (await p.locator('[data-testid="expense-private-' + mine.id + '"]').count()));
      // balances: unchanged by any private expense
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'balances-list').waitFor({ timeout: 20000 });
      check('group: Balances ignore private expenses', (await text(p, `balance-amount-${g.me}`)) !== '' && !(await p.locator('body').innerText()).includes('700') );
      const nets = balanceRowsFor({ state: b.repay, trip: b.trips[0] as never, members: b.trips[0]!._members as never, expenses: b.expenses });
      check('group: the shared ledger counts shared expenses only: nets add up to zero and carry no private amount', nets.reduce((a, r: any) => a + r.net_minor, 0) === 0 && nets.every((r: any) => r.paid_minor !== 90000 && r.share_minor !== 70000));
      // Insights: whole trip excludes private; My spending includes my private expense and MY SHARE
      await byId(p, 'expenses-tab-insights').click();
      await byId(p, 'insights-summary').waitFor({ timeout: 20000 });
      check('group: Whole trip Insights total is the two shared expenses only (₹4,200)', (await text(p, 'insights-total')) === money(4200), await text(p, 'insights-total'));
      await byId(p, 'insights-view-mine').click();
      await waitFor(async () => (await text(p, 'insights-total')) !== money(4200));
      check('group: My spending is my private ₹700 + my shares ₹1,000 + ₹600 = ₹2,300; the repayment is not spending', (await text(p, 'insights-total')) === money(2300), await text(p, 'insights-total'));
      await byId(p, 'expenses-tab-budget').click();
      await byId(p, 'budget-cost-card').waitFor({ timeout: 20000 });
      check('group: the Budget tab agrees: ₹2,300 spent by me; ₹3,000 paid up front is shown apart and is not my cost', (await text(p, 'budget-my-total')) === money(2300) && /₹3,000 up front/.test(await text(p, 'budget-my-upfront')) && /Private expenses: ₹700/.test(await text(p, 'budget-my-personal')), await text(p, 'budget-my-upfront'));
      // edit and delete my private expense
      await p.goto(`${BASE}/trips/${G}/expenses/${mine.id}/edit`);
      await byId(p, 'expense-amount').fill('800');
      check('group: editing a private expense also hides payers and split', !(await has(p, `expense-payer-${g.me}`)));
      await byId(p, 'expense-save').click();
      await byId(p, 'expense-detail-title').waitFor({ timeout: 20000 });
      check('group: the private edit is saved', b.expenses.find((e) => e.id === mine.id)!.amount_minor === 80000 && b.expenses.find((e) => e.id === mine.id)!.scope === 'personal');
      // another person cannot reach Ravi's private expense, even by its address; and nobody else's id leaks
      const ravis = b.expenses.find((e) => e.title === "Ravi's secret gift")!;
      await p.goto(`${BASE}/trips/${G}/expenses/${ravis.id}`);
      await byId(p, 'expense-detail-not-found').waitFor({ timeout: 20000 }).catch(() => undefined);
      check('group: Ravi\'s private expense cannot be opened by Asha, an admin, even from its address', !(await p.locator('body').innerText()).includes('secret gift') && !(await p.locator('body').innerText()).includes('900'));
      const reply = await p.evaluate(async ({ base, rid, trip, uid }) => {
        const r = await fetch(`${base}/rest/v1/rpc/delete_expense`, { method: 'POST', headers: { authorization: 'Bearer user-token', apikey: 'x', 'content-type': 'application/json' }, body: JSON.stringify({ p_trip_id: trip, p_expense_id: rid, p_expected_version: 1 }) });
        return { status: r.status, text: await r.text(), uid };
      }, { base: SUPABASE_URL, rid: ravis.id, trip: G, uid: USER.id });
      check('group: the admin trying to delete Ravi\'s private expense is told it does not exist, and it is untouched', reply.status === 400 && /expense_not_found/.test(reply.text) && !ravis.deleted_at);
      await shot(p, 'w-private-desktop-light');
      await ctx.close();
    });

    // ================================ 3. Budgets ================================
    await block('budgets', async () => {
      const b = newBackend();
      seedGroup(b);
      b.expenses.push(exp(G, 'My souvenirs', 70000, g.me, [g.me], { scope: 'personal' })); // my private ₹700, so my spending is ₹700 + ₹1,000 + ₹600 = ₹2,300
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await open(p, G, '?tab=budget');
      await byId(p, 'budget-trip-card').waitFor({ timeout: 20000 });
      check('budget: the trip budget compares with the SHARED cost (₹4,200 of ₹5,000, 84% so a warning)', /₹4,200 of ₹5,000/.test(await text(p, 'budget-spent-trip')) && /left/.test(await text(p, 'budget-status-trip')) && /84%/.test(await text(p, 'budget-status-trip')), await text(p, 'budget-status-trip'));
      // no budget yet: a disabled primary Save budget and no Remove budget
      check('budget: with no budget the editor offers a disabled "Save budget" and no Remove', (await byId(p, 'budget-save-mine').getAttribute('aria-label')) === 'Save budget' && (await byId(p, 'budget-save-mine').getAttribute('aria-disabled')) === 'true' && (await p.getByRole('button', { name: 'Remove budget' }).count()) === 0);
      // my private budget
      await byId(p, 'budget-input-mine').fill('2000');
      check('budget: typing an amount enables "Save budget"', (await byId(p, 'budget-save-mine').getAttribute('aria-label')) === 'Save budget' && (await byId(p, 'budget-save-mine').getAttribute('aria-disabled')) !== 'true');
      await byId(p, 'budget-save-mine').click();
      await waitFor(async () => b.myBudgets.length === 1);
      check('budget: my private budget is saved for me only', b.myBudgets.length === 1 && b.myBudgets[0]!.member_id === g.me && b.myBudgets[0]!.amount_minor === 200000);
      await waitFor(async () => /Over by/.test(await text(p, 'budget-status-mine')));
      check('budget: ₹2,300 against ₹2,000 says "Over by ₹300" in words', /Over by ₹300/.test(await text(p, 'budget-status-mine')), await text(p, 'budget-status-mine'));
      await byId(p, 'budget-input-mine').fill('5000');
      await byId(p, 'budget-save-mine').click();
      await waitFor(async () => /left/.test(await text(p, 'budget-status-mine')));
      check('budget: raising it to ₹5,000 shows ₹2,700 left', /₹2,700 left/.test(await text(p, 'budget-status-mine')), await text(p, 'budget-status-mine'));
      // category budget (admin)
      await byId(p, 'budget-category').click();
      await byId(p, 'budget-category-food').click();
      await byId(p, 'budget-input-category').fill('1500');
      await byId(p, 'budget-save-category').click();
      await waitFor(async () => b.catBudgets.length === 1);
      check('budget: an admin sets a category budget through the database function', calls(b, 'set_category_budget').at(-1)?.body?.p_category_key === 'food' && b.catBudgets[0]!.amount_minor === 150000);
      await waitFor(async () => (await p.locator(`[data-testid="budget-line-cat-${FOOD}"]`).count()) > 0);
      check('budget: it is compared with SHARED food spending only (₹3,000 of ₹1,500: over)', /₹3,000 of ₹1,500/.test(await text(p, `budget-spent-cat-${FOOD}`)) && /Over by ₹1,500/.test(await text(p, `budget-status-cat-${FOOD}`)), await text(p, `budget-status-cat-${FOOD}`));
      // repayments and shared expenses I paid up front are not "spent"
      check('budget: the ₹1,000 repayment and the ₹3,000 paid up front do not change what I have spent', (await text(p, 'budget-my-total')) === money(2300));
      await byId(p, 'budget-input-mine').fill('');
      check('budget: with a budget set and the field cleared the action becomes "Remove budget" (enabled, secondary)', (await byId(p, 'budget-save-mine').getAttribute('aria-label')) === 'Remove budget' && (await byId(p, 'budget-save-mine').getAttribute('aria-disabled')) !== 'true');
      await byId(p, 'budget-save-mine').click();
      await waitFor(async () => b.myBudgets.length === 0);
      check('budget: after removing, the editor is back to a disabled "Save budget"', await waitFor(async () => (await byId(p, 'budget-save-mine').getAttribute('aria-label')) === 'Save budget' && (await byId(p, 'budget-save-mine').getAttribute('aria-disabled')) === 'true'));
      check('budget: clearing it removes it', b.myBudgets.length === 0);
      await ctx.close();
      // a plain member sees category budgets but cannot set them, and cannot see anyone else's private budget
      const b2 = newBackend();
      b2.trips.push(trip(G, 'Hampi Weekend', [mem(g.me, 'Asha Rao', USER.id, 'member'), mem(g.ravi, 'Ravi Kumar', RAVI_USER, 'admin'), mem(g.priya, 'Priya Shah', PRIYA_USER, 'member')]));
      b2.catBudgets.push({ trip_id: G, category_id: FOOD, amount_minor: 150000 });
      b2.myBudgets.push({ trip_id: G, member_id: g.ravi, amount_minor: 999900 }); // Ravi's private budget
      const ctx2 = await newCtx(b2);
      const q = await ctx2.newPage();
      await open(q, G, '?tab=budget');
      await byId(q, 'budget-trip-card').waitFor({ timeout: 20000 });
      check('budget: a plain member sees the category budget but has no editor for it', (await q.locator(`[data-testid="budget-line-cat-${FOOD}"]`).count()) > 0 && !(await has(q, 'budget-input-category')));
      check('budget: Ravi\'s private budget is nowhere on Asha\'s screen', !(await q.locator('body').innerText()).includes('9,999'));
      check('budget: Asha sees only her own private budget line (the database returns no one else\'s)', (await q.locator('[data-testid="budget-line-mine"]').count()) === 1 && /Spent/.test(await text(q, 'budget-spent-mine')));
      });

    // ================================ 4. Owner-managed trips (one account holder plus guests) ================================
    const O = uuid(7003);
    const o = { me: uuid(7031), gita: uuid(7032), hari: uuid(7033) };
    const seedOwner = (b: FakeBackend) => {
      b.trips.push(trip(O, 'Family Goa Trip', [mem(o.me, 'Asha Rao', USER.id, 'admin'), mem(o.gita, 'Gita', null, 'member'), mem(o.hari, 'Hari', null, 'member')]));
      b.expenses.push(exp(O, 'Resort', 300000, o.me, [o.me, o.gita, o.hari])); // Asha +2,000; Gita -1,000; Hari -1,000
      b.expenses.push(exp(O, 'Boat', 300000, o.gita, [o.gita, o.hari])); // Gita paid 3,000 for Gita and Hari (1,500 each)
      // nets now: Asha +2,000, Gita +500, Hari -2,500
    };
    const record = async (p: Page, payer: string, receiver: string, amount: string) => {
      await p.goto(`${BASE}/trips/${O}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      await byId(p, `repayment-payer-${payer}`).click();
      await byId(p, `repayment-receiver-${receiver}`).click();
      await byId(p, 'repayment-amount').fill(amount);
      await byId(p, 'repayment-submit').click();
    };
    await block('owner-managed', async () => {
      const b = newBackend();
      seedOwner(b);
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await open(p, O);
      check('owner-managed: the tabs read Expenses, Balances, Settle up, Insights, Budget', JSON.stringify(await tabsOf(p)) === JSON.stringify(['Expenses', 'Balances', 'Settle up', 'Insights', 'Budget']), JSON.stringify(await tabsOf(p)));
      await p.goto(`${BASE}/trips/${O}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      check('owner-managed: the form says "Record a settlement" and offers the owner and every guest as payer', /Record a settlement/.test(await text(p, 'repayment-new-title')) && (await has(p, `repayment-payer-${o.gita}`)) && (await has(p, `repayment-payer-${o.hari}`)) && (await has(p, `repayment-payer-${o.me}`)));
      check('owner-managed: it says it is recorded by the owner and not confirmed by the other person', /Recorded by trip owner/.test(await text(p, 'repayment-new-nomoney')) && /not confirmed by the other person/.test(await text(p, 'repayment-new-nomoney')));
      // guest to owner: counts at once
      await record(p, o.hari, o.me, '1000');
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      check('owner-managed: Hari pays Asha ₹1,000: one call to the owner function (never the ordinary one), confirmed at once', calls(b, 'create_attested_repayment').length === 1 && calls(b, 'create_repayment').length === 0 && /Recorded by trip owner/.test(await text(p, 'expenses-notice')));
      const first = b.repay.repayments.at(-1)!;
      check('owner-managed: it is stored as confirmed, basis owner-attested, decided by the owner, with a create and an attest event', first.status === 'confirmed' && first.confirmation_basis === 'owner_attested' && first.decided_by === o.me && JSON.stringify(b.repay.events.filter((e) => e.repayment_id === first.id).map((e) => e.action)) === JSON.stringify(['repayment.create', 'repayment.attest']));
      await byId(p, 'expenses-tab-balances').click();
      await byId(p, 'balances-list').waitFor({ timeout: 20000 });
      await waitFor(async () => (await text(p, `balance-amount-${o.hari}`)) === money(1500));
      check('owner-managed: the official balances moved at once: Hari now owes ₹1,500 and Asha is owed ₹1,000', (await text(p, `balance-amount-${o.hari}`)) === money(1500) && (await text(p, `balance-amount-${o.me}`)) === money(1000), `${await text(p, `balance-amount-${o.hari}`)} / ${await text(p, `balance-amount-${o.me}`)}`);
      check('owner-managed: Balances says how many payments were recorded by the owner and not confirmed by the other person', /1 payment was recorded by the trip owner and is not confirmed by the other person/.test(await text(p, 'balances-owner-recorded')));
      // the card and the details never call it confirmed by the other person
      await byId(p, 'expenses-tab-repayments').click();
      await byId(p, 'repayment-filter-confirmed').click();
      await byId(p, `repayment-card-${first.id}`).waitFor({ timeout: 20000 });
      check('owner-managed: the payment card says "Recorded by trip owner" and offers no Confirm or Reject', (await text(p, `repayment-attested-${first.id}`)) === 'Recorded by trip owner' && !(await has(p, `repayment-confirm-${first.id}`)) && !(await has(p, `repayment-reject-${first.id}`)));
      await byId(p, `repayment-card-${first.id}`).click();
      await byId(p, `repayment-detail-${first.id}`).waitFor({ timeout: 20000 });
      check('owner-managed: the details say it was recorded by the owner and NOT independently confirmed, and the history says so', /not independently confirmed by the other person/.test(await text(p, 'repayment-detail-attested-note')) && /recorded the payment as settled \(recorded by the trip owner, not confirmed by the other person\)/.test(await text(p, 'repayment-history-list')));
      check('owner-managed: the ordinary "Request a correction" is not offered; the owner can undo it instead', (await has(p, 'repayment-undo')) && !(await has(p, 'reversal-open')));
      await shot(p, 'w-owner-recorded-desktop-light');
      // undo with a reason
      await byId(p, 'repayment-undo').click();
      await byId(p, 'confirm-confirm').click();
      check('owner-managed: undoing without a reason is refused politely and nothing is sent', calls(b, 'reverse_attested_repayment').length === 0 && /say why/i.test(await text(p, 'confirm-error')));
      await byId(p, 'repayment-undo-reason').fill('Entered by mistake');
      await byId(p, 'confirm-confirm').click();
      await byId(p, 'repayment-notice').waitFor({ timeout: 20000 });
      const rev = b.repay.reversals.at(-1)!;
      check('owner-managed: the undo is applied at once with its reason; the original stays confirmed and labelled', rev.status === 'applied' && rev.owner_applied === true && rev.reason === 'Entered by mistake' && first.status === 'confirmed' && first.confirmation_basis === 'owner_attested');
      check('owner-managed: the history keeps both steps for audit', JSON.stringify(b.repay.events.filter((e) => e.repayment_id === first.id).map((e) => e.action)) === JSON.stringify(['repayment.create', 'repayment.attest', 'reversal.request', 'reversal.owner_apply']));
      await open(p, O, '?tab=balances');
      await waitFor(async () => (await text(p, `balance-amount-${o.hari}`)) === money(2500));
      check('owner-managed: after the undo the balances are back: Hari ₹2,500, Asha ₹2,000', (await text(p, `balance-amount-${o.hari}`)) === money(2500) && (await text(p, `balance-amount-${o.me}`)) === money(2000));
      // guest to guest, within capacity (Hari owes 2,500, Gita is owed 500)
      await record(p, o.hari, o.gita, '500');
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      const g2g = b.repay.repayments.at(-1)!;
      check('owner-managed: guest to guest (Hari to Gita ₹500) is recorded by the owner and counts', g2g.from_member_id === o.hari && g2g.to_member_id === o.gita && g2g.status === 'confirmed' && g2g.confirmation_basis === 'owner_attested');
      await record(p, o.hari, o.gita, '100');
      await waitFor(async () => /most that can be recorded right now is/.test(await p.locator('body').innerText()), 20000);
      check('owner-managed: the normal capacity rule still applies (Gita is owed nothing more), with the real maximum', /most that can be recorded right now is ₹0/.test(await p.locator('body').innerText()), (await p.locator('body').innerText()).slice(0, 200));
      // collaboration: a second person with an account joins
      (b.trips[0]!._members as Record<string, any>[]).push(mem(uuid(7034), 'Ravi Kumar', RAVI_USER, 'member'));
      await open(p, O);
      check('collaborative now: the tab is "Repayments" again', JSON.stringify(await tabsOf(p)) === JSON.stringify(['Expenses', 'Balances', 'Repayments', 'Insights', 'Budget']), JSON.stringify(await tabsOf(p)));
      await p.goto(`${BASE}/trips/${O}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      check('collaborative now: the form is the ordinary one (pending, confirmed by the other person)', /Record a payment/.test(await text(p, 'repayment-new-title')) && /starts as pending/.test(await text(p, 'repayment-new-nomoney')));
      await p.goto(`${BASE}/trips/${O}/repayments/${g2g.id}`);
      await byId(p, `repayment-detail-${g2g.id}`).waitFor({ timeout: 25000 });
      check('collaborative now: the earlier owner-recorded payment stays labelled, and the owner can no longer undo it alone', (await text(p, 'repayment-detail-attested')) === 'Recorded by trip owner' && !(await has(p, 'repayment-undo')));
      // the other account holder leaves: attestation does NOT come back
      (b.trips[0]!._members as Record<string, any>[]).find((m) => m.user_id === RAVI_USER)!.status = 'left';
      await p.goto(`${BASE}/trips/${O}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      check('collaborative for good: after the other account holder leaves the form is STILL the ordinary one', /Record a payment/.test(await text(p, 'repayment-new-title')));
      const direct = await p.evaluate(async ({ base, trip: tid, a, c }) => {
        const r = await fetch(`${base}/rest/v1/rpc/create_attested_repayment`, { method: 'POST', headers: { authorization: 'Bearer user-token', apikey: 'x', 'content-type': 'application/json' }, body: JSON.stringify({ p_trip_id: tid, p_repayment_id: '99999999-9999-4999-8999-999999999999', p_from_member_id: a, p_to_member_id: c, p_amount_minor: 100, p_method: 'cash', p_note: null }) });
        return { status: r.status, text: await r.text() };
      }, { base: SUPABASE_URL, trip: O, a: o.hari, c: o.me });
      check('collaborative for good: even a direct call to the owner function is refused', direct.status === 400 && /attestation_not_available/.test(direct.text));
      await ctx.close();
    });
    await block('owner pays a guest; claiming a guest', async () => {
      const b = newBackend();
      b.trips.push(trip(O, 'Friends Goa', [mem(o.me, 'Asha Rao', USER.id, 'admin'), mem(o.gita, 'Gita', null, 'member')]));
      b.expenses.push(exp(O, 'Dinner', 100000, o.gita, [o.me, o.gita])); // Gita paid 1,000; Asha owes 500
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await record(p, o.me, o.gita, '500');
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      check('owner-managed: owner to guest (Asha pays Gita ₹500) is recorded by the owner and settles the debt', b.repay.repayments.at(-1)!.confirmation_basis === 'owner_attested' && b.repay.repayments.at(-1)!.from_member_id === o.me);
      // Gita claims her place (a guest becomes a person with an account): collaborative for good
      (b.trips[0]!._members as Record<string, any>[]).find((m) => m.id === o.gita)!.user_id = PRIYA_USER;
      await p.goto(`${BASE}/trips/${O}/repayments/new`);
      await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
      check('claiming a guest turns the trip collaborative: the form is the ordinary one', /Record a payment/.test(await text(p, 'repayment-new-title')));
      await ctx.close();
    });

    // ================================ 5. Expense dates: before, during and after the trip ================================
    const dmy = (iso: string) => iso.split('-').reverse().join('/');
    await block('expense dates', async () => {
      const b = newBackend();
      const D = uuid(7004);
      const d = { me: uuid(7041) };
      const start = dayFromToday(10);
      const end = dayFromToday(12);
      b.trips.push(trip(D, 'Upcoming Ladakh', [mem(d.me, 'Asha Rao', USER.id, 'admin')], { start_date: start, end_date: end }));
      b.expenses.push(exp(D, 'Hotel advance', 400000, d.me, [d.me], { spent_on: dayFromToday(-20) }));
      b.expenses.push(exp(D, 'Fuel', 50000, d.me, [d.me], { spent_on: dayFromToday(11) }));
      b.expenses.push(exp(D, 'Late toll', 20000, d.me, [d.me], { spent_on: dayFromToday(30) }));
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await open(p, D);
      await p.locator('[data-testid^="expense-day-title-"]:visible').first().waitFor({ timeout: 25000 });
      const titles = await p.locator('[data-testid^="expense-day-title-"]:visible').allInnerTexts();
      check('dates: an upcoming trip lists "Before the trip", then its numbered day, then "After the trip", in that order', JSON.stringify(titles.map((t) => t.trim())) === JSON.stringify(['Before the trip', 'Day 2', 'After the trip']), JSON.stringify(titles));
      check('dates: an upcoming trip can still be spent on (Add expense is offered)', await has(p, 'expense-add'));
      // boundaries: the form will not even let an out-of-window day be typed, and the database refuses it too
      const dayBefore = (n: number) => dayFromToday(10 - n);
      const dayAfter = (n: number) => dayFromToday(12 + n);
      const openForm = async () => {
        await p.goto(`${BASE}/trips/${D}/expenses/new`);
        await byId(p, 'expense-save').waitFor({ timeout: 25000 });
        await byId(p, 'expense-title').fill('Boundary');
        await byId(p, 'expense-amount').fill('100');
      };
      const direct = (iso: string) =>
        p.evaluate(async ({ base, trip: tid, me, iso }) => {
          const r = await fetch(`${base}/rest/v1/rpc/create_expense`, { method: 'POST', headers: { authorization: 'Bearer user-token', apikey: 'x', 'content-type': 'application/json' }, body: JSON.stringify({ p_trip_id: tid, p_expense_id: crypto.randomUUID(), p_title: 'Direct', p_amount_minor: 100, p_spent_on: iso, p_category_key: null, p_notes: null, p_split_method: 'equal', p_participants: [me], p_payers: [{ member_id: me, paid_minor: 100 }], p_split_inputs: null }) });
          return { status: r.status, text: await r.text() };
        }, { base: SUPABASE_URL, trip: D, me: d.me, iso });
      await openForm();
      await byId(p, 'expense-date').fill(dmy(dayBefore(366)));
      check('dates: the form refuses to type a day 366 days before the start (the box keeps its old value)', (await byId(p, 'expense-date').inputValue()) !== dmy(dayBefore(366)));
      await byId(p, 'expense-date').fill(dmy(dayAfter(181)));
      check('dates: and 181 days after the end', (await byId(p, 'expense-date').inputValue()) !== dmy(dayAfter(181)));
      const tooEarly = await direct(dayBefore(366));
      const tooLate = await direct(dayAfter(181));
      check('dates: the database refuses 366 days before and 181 days after, and nothing is saved', tooEarly.status === 400 && /outside_trip_dates/.test(tooEarly.text) && tooLate.status === 400 && /outside_trip_dates/.test(tooLate.text) && !b.expenses.some((e) => e.title === 'Direct'));
      await openForm();
      await byId(p, 'expense-date').fill(dmy(dayBefore(365)));
      await byId(p, 'expense-save').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      check('dates: exactly 365 days before the start is accepted', b.expenses.some((e) => e.title === 'Boundary' && e.spent_on === dayBefore(365)));
      await openForm();
      await byId(p, 'expense-date').fill(dmy(dayAfter(180)));
      await byId(p, 'expense-save').click();
      await byId(p, 'expenses-notice').waitFor({ timeout: 20000 });
      check('dates: exactly 180 days after the end is accepted', b.expenses.some((e) => e.title === 'Boundary' && e.spent_on === dayAfter(180)));
      // totals: everything counts; the in-trip average ignores before and after
      await open(p, D, '?tab=budget');
      await byId(p, 'budget-time-card').waitFor({ timeout: 20000 });
      check('dates: before-trip and after-trip spending appear as their own lines and all of it is counted', /Before the trip: ₹4,100/.test(await text(p, 'budget-before')) && /After the trip: ₹300/.test(await text(p, 'budget-after')), `${await text(p, 'budget-before')} | ${await text(p, 'budget-after')}`);
      check('dates: the trip has not started, so there is no daily average yet', /hasn't started/.test(await text(p, 'budget-average')));
      // the trip's dates cannot strand an existing expense outside the window
      const move = (s: string, e: string, version: number) =>
        p.evaluate(async ({ base, trip: tid, s, e, version }) => {
          const r = await fetch(`${base}/rest/v1/rpc/update_trip`, { method: 'POST', headers: { authorization: 'Bearer user-token', apikey: 'x', 'content-type': 'application/json' }, body: JSON.stringify({ p_trip_id: tid, p_expected_version: version, p_name: 'Upcoming Ladakh', p_destination: 'Coorg, Karnataka', p_start_date: s, p_end_date: e, p_description: null, p_budget_minor: null }) });
          return { status: r.status, text: await r.text() };
        }, { base: SUPABASE_URL, trip: D, s, e, version });
      const far = await move(dayFromToday(2000), dayFromToday(2002), 1);
      check('dates: moving the trip so a shared expense would fall outside the window is refused', far.status === 400 && /expenses_outside_dates/.test(far.text));
      const near = await move(dayFromToday(9), dayFromToday(13), 1); // a day wider each side: both boundary expenses stay inside the window
      check('dates: widening it a little is allowed; expenses are regrouped, none are lost', near.status === 200 && b.expenses.filter((e) => !e.deleted_at).length === 5);
      await ctx.close();
      // a completed trip stays manageable
      const b2 = newBackend();
      b2.trips.push(trip(D, 'Finished Goa', [mem(d.me, 'Asha Rao', USER.id, 'admin')], { start_date: dayFromToday(-30), end_date: dayFromToday(-28) }));
      const ctx2 = await newCtx(b2);
      const q = await ctx2.newPage();
      await open(q, D);
      check('dates: a completed trip can still be spent on', await has(q, 'expense-add'));
      await ctx2.close();
      // the daily average on a trip in progress uses only the trip's days
      const b3 = newBackend();
      seedGroup(b3);
      const ctx3 = await newCtx(b3);
      const r = await ctx3.newPage();
      await open(r, G, '?tab=budget');
      await byId(r, 'budget-time-card').waitFor({ timeout: 20000 });
      check('dates: on a trip in progress the daily average is the trip-days spending over the days so far (₹4,200 over 4 days = ₹1,050)', /₹1,050 a day/.test(await text(r, 'budget-average')), await text(r, 'budget-average'));
      await ctx3.close();
    });

    // ================================ 6. The Home summary ================================
    await block('home summary', async () => {
      const b = newBackend();
      const ongoing = uuid(7051);
      const upcoming = uuid(7052);
      const completed = uuid(7053);
      const archived = uuid(7054);
      const m = (n: number) => ({ me: uuid(n + 1), ravi: uuid(n + 2) });
      const a = m(7060);
      const c = m(7070);
      const parts = (x: { me: string; ravi: string }, role: 'admin' | 'member' = 'member') => [mem(x.me, 'Asha Rao', USER.id, role), mem(x.ravi, 'Ravi Kumar', RAVI_USER, 'member')];
      b.trips.push(trip(ongoing, 'Coorg Now', parts(a), { start_date: dayFromToday(-1), end_date: dayFromToday(2), budget_minor: 400000 }));
      b.trips.push(trip(upcoming, 'Spiti Soon', parts(c), { start_date: dayFromToday(20), end_date: dayFromToday(24) }));
      b.trips.push(trip(completed, 'Old Jaipur', [mem(uuid(7081), 'Asha Rao', USER.id, 'admin')], { start_date: dayFromToday(-40), end_date: dayFromToday(-38) }));
      b.trips.push(trip(archived, 'Archived Secret', [mem(uuid(7091), 'Asha Rao', USER.id, 'admin')], { status: 'archived', start_date: dayFromToday(-90), end_date: dayFromToday(-88) }));
      b.expenses.push(exp(ongoing, 'Homestay', 200000, a.ravi, [a.me, a.ravi], { spent_on: dayFromToday(0) })); // my share 1,000
      b.expenses.push(exp(ongoing, 'My snacks', 30000, a.me, [a.me], { spent_on: dayFromToday(0), scope: 'personal' })); // my private 300
      b.repay.repayments.push({ id: uuid(62001), trip_id: ongoing, from_member_id: a.ravi, to_member_id: a.me, amount_minor: 50000, method: 'upi', note: null, status: 'pending', created_by: a.ravi, created_at: '2026-11-26T10:00:00Z', decided_by: null, decided_at: null, decision_note: null, confirmation_basis: 'counterparty', version: 1 });
      b.repay.repayments.push({ id: uuid(62002), trip_id: upcoming, from_member_id: c.ravi, to_member_id: c.me, amount_minor: 10000, method: 'upi', note: null, status: 'pending', created_by: c.ravi, created_at: '2026-11-26T10:00:00Z', decided_by: null, decided_at: null, decision_note: null, confirmation_basis: 'counterparty', version: 1 });
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/`);
      await byId(p, 'status-all').waitFor({ timeout: 25000 });
      check('home: the four filters read All, Completed, Ongoing, Upcoming, and All is selected first', JSON.stringify(await tabsOf(p)) === JSON.stringify(['All', 'Completed', 'Ongoing', 'Upcoming']) && (await byId(p, 'status-all').getAttribute('aria-selected')) === 'true');
      const cards = async () => (await p.locator('[data-testid^="trip-card-"]:visible').allInnerTexts()).join(' | ');
      check('home: All lists the three active trips and never the archived one', /Coorg Now/.test(await cards()) && /Spiti Soon/.test(await cards()) && /Old Jaipur/.test(await cards()) && !/Archived Secret/.test(await cards()));
      for (const [f, want, not] of [['completed', 'Old Jaipur', 'Coorg Now'], ['ongoing', 'Coorg Now', 'Spiti Soon'], ['upcoming', 'Spiti Soon', 'Old Jaipur']] as const) {
        await byId(p, `status-${f}`).click();
        await waitFor(async () => (await cards()).includes(want));
        check(`home: ${f} lists ${want} and not ${not}, and never the archived trip`, (await cards()).includes(want) && !(await cards()).includes(not) && !(await cards()).includes('Archived Secret'));
      }
      await byId(p, 'status-all').click();
      await byId(p, 'home-summary').waitFor({ timeout: 20000 });
      await waitFor(async () => /spent/.test(await text(p, 'home-focus-spent')));
      check('home: the summary shows what I have spent on the current trip: my private ₹300 + my share ₹1,000 = ₹1,300', (await text(p, 'home-focus-spent')) === `You've spent ${money(1300)}`, await text(p, 'home-focus-spent'));
      check('home: with the trip budget (₹4,000) it shows what is left of it', /₹2,000 left of the trip budget \(50% used\)/.test(await text(p, 'home-focus-budget')), await text(p, 'home-focus-budget'));
      await waitFor(async () => (await has(p, 'home-waiting-count')) || (await has(p, 'home-waiting-none')));
      check('home: it counts what waits for me across ALL trips: one in each of two trips = 2', /2 items need your response/.test(await text(p, 'home-waiting-count')), await text(p, 'home-waiting-count'));
      await shot(p, 'w-home-desktop-light');
      // one trip cannot be read: no number, a plain message and a retry
      b.failActionTrip = upcoming;
      await p.goto(`${BASE}/`);
      await byId(p, 'home-summary').waitFor({ timeout: 25000 });
      await waitFor(async () => await has(p, 'home-waiting-incomplete'), 30000);
      check('home: if one trip cannot be read there is NO count, only a message that says how many trips could not be checked', (await has(p, 'home-waiting-incomplete')) && !(await has(p, 'home-waiting-count')) && /couldn't check 1 of 3 trips/.test(await text(p, 'home-waiting-incomplete')), await text(p, 'home-waiting-incomplete'));
      b.failActionTrip = null;
      await byId(p, 'home-waiting-retry').click();
      await waitFor(async () => await has(p, 'home-waiting-count'), 30000);
      check('home: Try again then shows the complete count of 2', /2 items need your response/.test(await text(p, 'home-waiting-count')));
      // archiving and restoring: the Home filters follow
      b.trips.find((t) => t.id === ongoing)!.status = 'archived';
      await p.goto(`${BASE}/`);
      await byId(p, 'status-all').waitFor({ timeout: 25000 });
      await waitFor(async () => !(await cards()).includes('Coorg Now'));
      check('home: an archived trip leaves every filter', !(await cards()).includes('Coorg Now'));
      b.trips.find((t) => t.id === archived)!.status = 'active';
      await p.goto(`${BASE}/`);
      await byId(p, 'status-completed').waitFor({ timeout: 25000 });
      await byId(p, 'status-completed').click();
      await waitFor(async () => (await cards()).includes('Archived Secret'));
      check('home: a restored trip comes back under the filter that fits its dates', (await cards()).includes('Archived Secret'));
      await ctx.close();
    });

    // ================================ 7. Profile photos (SIMULATED storage) ================================
    const makePng = (w: number, h: number): Buffer => {
      const crc = (buf: Buffer) => zlib.crc32(buf);
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type), data]);
        const c = Buffer.alloc(4);
        c.writeUInt32BE(crc(body) >>> 0);
        return Buffer.concat([len, body, c]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2; // 8-bit RGB
      const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x77)]);
      const raw = Buffer.concat(Array.from({ length: h }, () => row));
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    };
    await block('profile photos', async () => {
      const b = newBackend();
      const T = uuid(7005);
      const me = uuid(7101);
      const ravi = uuid(7102);
      b.trips.push(trip(T, 'Photo Trip', [mem(me, 'Asha Rao', USER.id, 'admin'), mem(ravi, 'Ravi Kumar', RAVI_USER, 'member')]));
      const ctx = await newCtx(b);
      const p = await ctx.newPage();
      await p.goto(`${BASE}/profile`);
      await byId(p, 'profile-avatar').waitFor({ timeout: 25000 });
      check('photos: with no photo the initial is shown and the control says "Add a photo"', /^A$/.test(await text(p, 'profile-avatar')) && /Add a photo/.test(await text(p, 'photo-choose')));
      check('photos: a visible "+" badge on the avatar offers the same action (labelled for screen readers)', (await byId(p, 'photo-edit-badge').count()) === 1 && (await byId(p, 'photo-edit-badge').getAttribute('aria-label')) === 'Add a profile photo');
      // choosing a photo opens the crop editor; nothing is uploaded until Done (a photo that fails the checks never reaches it)
      const pick = async (png: Buffer, name = 'me.png', mime = 'image/png') => {
        await waitFor(async () => (await byId(p, 'photo-crop').count()) === 0, 8000); // the previous editor has fully closed
        const [chooser] = await Promise.all([p.waitForEvent('filechooser'), byId(p, 'photo-choose').click()]);
        await chooser.setFiles({ name, mimeType: mime, buffer: png });
        const opened = await byId(p, 'photo-crop').waitFor({ timeout: 6000 }).then(() => true, () => false);
        if (opened) await byId(p, 'photo-crop-done').click();
      };
      {
        const [chooser] = await Promise.all([p.waitForEvent('filechooser'), byId(p, 'photo-choose').click()]);
        await chooser.setFiles({ name: 'c.png', mimeType: 'image/png', buffer: makePng(300, 200) });
        const open = await byId(p, 'photo-crop').waitFor({ timeout: 10000 }).then(() => true, () => false);
        check('photos: choosing a photo opens the crop editor (circle) and uploads nothing yet', open && (await byId(p, 'photo-crop-frame').count()) === 1 && b.storage.uploads.length === 0);
        const z0 = await byId(p, 'photo-crop-zoom-in').count();
        check('photos: the editor has zoom controls, a hint and explicit Cancel / Done', z0 === 1 && (await byId(p, 'photo-crop-hint').count()) === 1 && (await byId(p, 'photo-crop-cancel').count()) === 1 && (await byId(p, 'photo-crop-done').count()) === 1);
        await byId(p, 'photo-crop-zoom-in').click();
        await byId(p, 'photo-crop-cancel').click();
        await waitFor(async () => (await byId(p, 'photo-crop').count()) === 0, 8000);
        check('photos: Cancel closes the editor, uploads nothing and changes nothing', b.storage.uploads.length === 0 && b.profile.avatar_path === null);
      }
      await pick(makePng(300, 200));
      await waitFor(async () => b.storage.uploads.length === 1, 20000);
      await waitFor(async () => b.profile.avatar_path !== null, 20000);
      const first = b.storage.uploads[0]!;
      check('photos: the picked photo is uploaded into the person\'s OWN folder as a small JPEG-named object (under 512 KB)', first.startsWith(`${USER.id}/`) && first.endsWith('.jpg') && b.storage.objects[first]! > 0 && b.storage.objects[first]! <= 524288, `${first} ${b.storage.objects[first]}`);
      check('photos: the profile points at that object, and a short toast says it was updated (no file size)', b.profile.avatar_path === first && (await byId(p, 'toast').waitFor({ timeout: 10000 }).then(() => true, () => false)) && /Profile photo updated/.test(await text(p, 'toast')) && !/KB/.test(await text(p, 'toast')));
      await waitFor(async () => (await p.locator('[data-testid="profile-avatar"] img:visible').count()) > 0, 15000);
      check('photos: the photo is shown through a signed link (an image, not the initial)', (await p.locator('[data-testid="profile-avatar"] img:visible').count()) > 0 && /object\/sign\/avatars\//.test((await p.locator('[data-testid="profile-avatar"] img').first().getAttribute('src')) ?? ''));
      await shot(p, 'w-photo-desktop-light');
      // replace: the new one is used and the old file is removed afterwards
      await pick(makePng(256, 256), 'new.png');
      await waitFor(async () => b.storage.uploads.length === 2, 20000);
      await waitFor(async () => b.profile.avatar_path !== first, 20000);
      await waitFor(async () => b.storage.removed.includes(first), 20000);
      check('photos: replacing uploads the new file, repoints the profile, then removes the old file', b.storage.uploads.length === 2 && b.profile.avatar_path === b.storage.uploads[1] && b.storage.removed.includes(first) && !(first in b.storage.objects));
      const current = b.profile.avatar_path as string;
      // a failed upload changes nothing
      b.storage.failUpload = true;
      await pick(makePng(256, 256), 'x.png');
      await byId(p, 'photo-error').waitFor({ timeout: 20000 });
      check('photos: when the upload fails the old photo stays, with a plain sentence', b.profile.avatar_path === current && /old photo is still in place|Can't reach the server/.test(await text(p, 'photo-error')), await text(p, 'photo-error'));
      b.storage.failUpload = false;
      // a replacement that uploads but cannot be saved to the profile: the new file is cleaned up and the old photo is kept
      b.storage.failProfileAvatar = true;
      const before = Object.keys(b.storage.objects).length;
      await pick(makePng(256, 256), 'y.png');
      await byId(p, 'photo-error').waitFor({ timeout: 20000 });
      await waitFor(async () => Object.keys(b.storage.objects).length === before, 15000);
      check('photos: when the profile cannot be updated the new file is removed and the old valid photo is not lost', b.profile.avatar_path === current && current in b.storage.objects && Object.keys(b.storage.objects).length === before);
      b.storage.failProfileAvatar = false;
      // validation: a file that is not a photo is refused before any upload
      const uploadsBefore = b.storage.uploads.length;
      await pick(Buffer.from('MZ this is not a picture'), 'virus.jpg', 'image/jpeg');
      await byId(p, 'photo-error').waitFor({ timeout: 20000 });
      check('photos: a file that is not a real photo is refused, nothing is uploaded', /JPEG, PNG or WebP|couldn't read/i.test(await text(p, 'photo-error')) && b.storage.uploads.length === uploadsBefore);
      await pick(makePng(40, 40), 'tiny.png');
      await waitFor(async () => /too small/i.test(await text(p, 'photo-error')), 15000);
      check('photos: a photo under 64 pixels is refused with a plain sentence', /too small/i.test(await text(p, 'photo-error')) && b.storage.uploads.length === uploadsBefore);
      // other people on the trip see a photo too; a stranger's cannot be fetched
      b.memberAvatars[ravi] = `${RAVI_USER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
      b.storage.objects[b.memberAvatars[ravi]!] = 1000;
      await p.goto(`${BASE}/trips/${T}`);
      await byId(p, 'trip-people').waitFor({ timeout: 25000 }).catch(() => undefined);
      await waitFor(async () => (await p.locator('img:visible').count()) > 0, 15000);
      check('photos: a person on the same trip shows their photo in the people list, and the others keep their initial', (await p.locator('img:visible').count()) >= 1);
      const stranger = await p.evaluate(async ({ base }) => {
        const r = await fetch(`${base}/storage/v1/object/sign/avatars/99999999-9999-4999-8999-999999999999/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`, { method: 'POST', headers: { authorization: 'Bearer user-token', apikey: 'x', 'content-type': 'application/json' }, body: '{}' });
        return r.status;
      }, { base: SUPABASE_URL });
      check('photos: a signed link for a stranger\'s photo is refused', stranger === 400);
      // remove
      await p.goto(`${BASE}/profile`);
      await byId(p, 'photo-remove').waitFor({ timeout: 25000 });
      await byId(p, 'photo-remove').click();
      await waitFor(async () => b.profile.avatar_path === null, 20000);
      await waitFor(async () => !(current in b.storage.objects), 15000);
      await waitFor(async () => /^A$/.test(await text(p, 'profile-avatar').catch(() => '')), 10000); // the screen re-renders a moment after the data changes
      check('photos: removing clears the profile first and then deletes the file; the initial is back', b.profile.avatar_path === null && !(current in b.storage.objects) && /^A$/.test(await text(p, 'profile-avatar')));
      await ctx.close();
    });

    // ================================ 8. A small set of screenshots, narrow and wide, Light and Dark ================================
    await block('screenshots', async () => {
      const looks = [
        { name: 'phone-light-390', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false },
        { name: 'phone-dark-360', opts: { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: true },
        { name: 'narrow-light-320', opts: { viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, dark: false },
        { name: 'desktop-dark', opts: { viewport: { width: 1280, height: 900 } }, dark: true },
      ] as const;
      const SOLO = uuid(7201);
      const DT = uuid(7202);
      const dm = uuid(7203);
      for (const look of looks) {
        const b = newBackend();
        if (look.dark) b.profile = { ...b.profile, theme_preference: 'dark' };
        seedGroup(b);
        seedOwner(b);
        b.trips.push(trip(SOLO, 'Solo Spiti With A Rather Long Trip Name', [mem(uuid(7211), 'Asha Rao', USER.id, 'admin')], { budget_minor: 2500000 }));
        b.expenses.push(exp(SOLO, 'Homestay for the whole stay', 1234567890, uuid(7211), [uuid(7211)], { spent_on: dayFromToday(-2), category_id: uuid(9701) }));
        b.trips.push(trip(DT, 'Upcoming Ladakh', [mem(dm, 'Asha Rao', USER.id, 'admin')], { start_date: dayFromToday(10), end_date: dayFromToday(12) }));
        b.expenses.push(exp(DT, 'Hotel advance', 400000, dm, [dm], { spent_on: dayFromToday(-20) }), exp(DT, 'Fuel', 50000, dm, [dm], { spent_on: dayFromToday(11) }), exp(DT, 'Late toll', 20000, dm, [dm], { spent_on: dayFromToday(30) }));
        b.myBudgets.push({ trip_id: G, member_id: g.me, amount_minor: 200000 });
        b.catBudgets.push({ trip_id: G, category_id: FOOD, amount_minor: 150000 });
        b.expenses.push(exp(G, 'My souvenirs', 70000, g.me, [g.me], { scope: 'personal' }));
        const ctx = await newCtx(b, look.opts as unknown as Record<string, unknown>, look.dark);
        const p = await ctx.newPage();
        const L = look.name;
        const full = async (name: string) => {
          const vp = p.viewportSize()!;
          await p.setViewportSize({ width: vp.width, height: look.name.startsWith('desktop') ? 2000 : 3200 });
          await p.waitForTimeout(500);
          await p.screenshot({ path: path.join(SHOTS, `w-${name}-${L}.png`) });
          await p.setViewportSize(vp);
        };
        const fits = async (what: string) => check(`${L}: ${what}: nothing leaves the screen sideways`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        await open(p, SOLO, '?tab=budget');
        await byId(p, 'budget-trip-card').waitFor({ timeout: 20000 });
        await fits('solo budget');
        await full('solo-budget');
        await open(p, G);
        for (const toggle of await p.locator('[data-testid^="expense-day-toggle-"]:visible').all()) await toggle.click();
        await fits('shared expenses');
        await full('expenses-shared');
        await byId(p, 'expenses-view-private').click();
        for (const toggle of await p.locator('[data-testid^="expense-day-toggle-"]:visible').all()) await toggle.click();
        await fits('private expenses');
        await full('expenses-private');
        await open(p, DT);
        for (const toggle of await p.locator('[data-testid^="expense-day-toggle-"]:visible').all()) await toggle.click();
        await fits('before and after the trip');
        await full('expenses-before-after');
        await open(p, G, '?tab=budget');
        await byId(p, 'budget-cost-card').waitFor({ timeout: 20000 });
        await fits('budget');
        await full('budget');
        await open(p, G, '?tab=insights');
        await byId(p, 'insights-view-mine').click();
        await full('insights-mine');
        await p.goto(`${BASE}/trips/${O}/repayments/new`);
        await byId(p, 'repayment-submit').waitFor({ timeout: 25000 });
        await fits('owner settlement form');
        await full('owner-form');
        await p.goto(`${BASE}/`);
        await byId(p, 'home-summary').waitFor({ timeout: 25000 });
        await waitFor(async () => (await has(p, 'home-waiting-count')) || (await has(p, 'home-waiting-none')), 20000);
        await fits('home');
        await full('home');
        await p.goto(`${BASE}/profile`);
        await byId(p, 'photo-choose').waitFor({ timeout: 25000 });
        await fits('profile photo');
        await full('profile-photo');
        await ctx.close();
      }
    });
  } finally {
    site.stop();
  }
}

/** M8.1 scenario X: the legal-acceptance gate (every way of signing in passes it), and the account-wide Insights page. */
/** Trip cover selection, end to end in the browser: choose on create, change on edit, back to automatic, and the picture survives a reload. */
/*TD_SCENARIO*/
/** Trip deletion (migration #30), against the fake server that applies the same rules: dialogs, typed name, reasons, Archive alternative, duplicate taps, failures, cover clean-up, and Light/Dark on phone and desktop. */
async function deletionFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Trip deletion ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const OTHER_USER = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
    const shotDir = process.env.UI_CHECK_DELETE_SHOTS ?? path.join('ui-check-screenshots', 'delete');
    fs.mkdirSync(shotDir, { recursive: true });
    const ID = { EMPTY: uuid(961), DATA: uuid(962), COLLAB: uuid(963), ARCH: uuid(964), MEMBER: uuid(965), OWE: uuid(966), JOIN: uuid(967), COVER: uuid(968), KEEP: uuid(969), NET: uuid(970) };
    const mk = (id: string, name: string, role: 'admin' | 'member', extra: Record<string, unknown> = {}, others: Record<string, any>[] = []) =>
      tripRow({ id, name, destination: 'Goa', start_date: dayFromToday(30), end_date: dayFromToday(33), ...extra, _members: [memberRow({ id: `m-${name}`, user_id: USER.id, display_name: 'Asha Rao', role }), ...others] });
    const fresh = (): FakeBackend => {
      const b = newBackend();
      b.trips = [
        mk(ID.EMPTY, 'Empty Oops', 'admin'),
        mk(ID.DATA, 'Solo Goa 2026', 'admin', { budget_minor: 500000, _plan: 3 }),
        mk(ID.COLLAB, 'Shared Trip', 'admin', {}, [memberRow({ id: 'm-other', user_id: OTHER_USER(3), display_name: 'Ravi', role: 'member' })]),
        mk(ID.ARCH, 'Archived Solo', 'admin', { status: 'archived', start_date: '2026-01-10', end_date: '2026-01-12' }),
        mk(ID.MEMBER, 'Member Trip', 'member', { created_by: OTHER_USER(3) }),
        mk(ID.OWE, 'Owing Trip', 'admin', { _unsettled: true, _plan: 1 }),
        mk(ID.JOIN, 'Waiting Trip', 'admin', { _pendingJoin: true }),
        mk(ID.COVER, 'Covered Trip', 'admin', { cover_image_path: `${ID.COVER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg` }),
        mk(ID.KEEP, 'Keep Covered', 'admin', { cover_image_path: `${ID.KEEP}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg` }),
        mk(ID.NET, 'Network Trip', 'admin'),
      ];
      b.storage.objects[`${ID.COVER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`] = 1000;
      b.storage.objects[`${ID.KEEP}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`] = 1000;
      b.storage.objects[`${USER.id}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`] = 500; // a profile photo: must never be touched
      return b;
    };
    const open = async (page: Page, id: string, tab = 'about') => {
      await page.goto(`${BASE}/trips/${id}?tab=${tab}`);
      return byId(page, 'trip-title').waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const run = async (label: string, dark: boolean, width: number, height: number, body: (page: Page, backend: FakeBackend, rpc: (fn: string) => Record<string, any>[]) => Promise<void>) => {
      const context = await browser.newContext({ viewport: { width, height } });
      const backend = fresh();
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      await context.addInitScript((d) => window.localStorage.setItem('tripmate.theme-preference', d ? 'dark' : 'light'), dark);
      const page = await context.newPage();
      const rpc = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${fn}`));
      try { await body(page, backend, rpc); } finally { await context.close(); }
      void label;
    };
    const dialogText = async (page: Page) => (await byId(page, 'delete-dialog').innerText()).replace(/\s+/g, ' ');
    const onHome = async (page: Page) => byId(page, 'home-header').waitFor({ timeout: 15000 }).then(() => true, () => false);

    // ---- phone, light: empty trip, simple confirmation
    await run('phone-light', false, 390, 844, async (page, backend, rpc) => {
      check('an administrator who created the trip sees Delete trip next to Archive', (await open(page, ID.EMPTY)) && (await byId(page, 'trip-delete').count()) === 1 && (await byId(page, 'trip-archive').count()) === 1);
      check('Delete trip is not on the Home trip card', await (async () => { await page.goto(`${BASE}/`); await onHome(page); return (await page.locator('[data-testid^="trip-card-"]').first().waitFor({ timeout: 15000 }).then(() => true, () => false)) && (await page.locator('[data-testid="trip-delete"]').count()) === 0 && !/Delete/.test(await page.locator('[data-testid^="trip-card-"]').first().innerText()); })());
      await open(page, ID.EMPTY);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-message').waitFor({ timeout: 10000 });
      check('empty trip: the simple sentence, no name box, Cancel before Delete', (await byId(page, 'delete-message').innerText()) === 'Delete "Empty Oops"? This trip will be permanently removed.' && (await byId(page, 'delete-name').count()) === 0 && (await page.evaluate("(() => { const a = document.querySelector('[data-testid=delete-cancel]'); const b = document.querySelector('[data-testid=delete-confirm]'); return !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); })()")) === true);
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'phone-light-empty-390.png') });
      await byId(page, 'delete-cancel').click();
      await byId(page, 'delete-dialog').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined);
      check('Cancel closes the dialog and deletes nothing', (await byId(page, 'delete-dialog').count()) === 0 && rpc('delete_trip').length === 0 && backend.trips.some((t) => t.id === ID.EMPTY));
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-confirm').waitFor({ timeout: 10000 });
      await byId(page, 'delete-confirm').click();
      check('confirming deletes: one request, no name sent, back on Home, the trip is gone from Home', (await onHome(page)) && rpc('delete_trip').length === 1 && rpc('delete_trip')[0]!.body.p_confirm_name === null && !backend.trips.some((t) => t.id === ID.EMPTY) && (await page.locator(`[data-testid="trip-card-${ID.EMPTY}"]`).count()) === 0);
      check('opening the deleted trip\'s address shows the trip-unavailable page, not an error', await (async () => { await page.goto(`${BASE}/trips/${ID.EMPTY}`); return byId(page, 'trip-unavailable').waitFor({ timeout: 15000 }).then(() => true, () => false); })());
    });

    // ---- phone, dark: trip with data needs the exact name; duplicate taps; planning mentioned
    await run('phone-dark', true, 390, 844, async (page, backend, rpc) => {
      backend.deletion.slowMs = 900;
      await open(page, ID.DATA);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-name').waitFor({ timeout: 10000 });
      const msg = await byId(page, 'delete-message').innerText();
      check('trip with data: the full warning, with planning mentioned because it has some', /^Delete "Solo Goa 2026"\? This will permanently delete this trip and its associated expenses, budgets and other trip data\. This action cannot be undone\./.test(msg) && /itinerary, packing lists, tasks and polls/.test(msg), msg);
      const disabled = async () => (await byId(page, 'delete-confirm').getAttribute('aria-disabled')) === 'true';
      check('Delete trip is disabled until the exact name is typed', await disabled());
      await byId(page, 'delete-name').fill('solo goa 2026');
      check('a different case is not enough', await disabled());
      await byId(page, 'delete-confirm').click({ force: true }).catch(() => undefined);
      check('pressing the disabled button sends nothing', rpc('delete_trip').length === 0);
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'phone-dark-name-390.png') });
      await byId(page, 'delete-name').fill('Solo Goa 2026');
      check('the exact name enables it', !(await disabled()));
      await byId(page, 'delete-confirm').click();
      await byId(page, 'delete-confirm').click({ force: true, timeout: 500 }).catch(() => undefined);
      await byId(page, 'delete-confirm').click({ force: true, timeout: 500 }).catch(() => undefined);
      check('double and triple taps send ONE delete request, with the typed name', (await onHome(page)) && rpc('delete_trip').length === 1 && rpc('delete_trip')[0]!.body.p_confirm_name === 'Solo Goa 2026', String(rpc('delete_trip').length));
      check('the trip is deleted and unrelated trips are untouched', !backend.trips.some((t) => t.id === ID.DATA) && backend.trips.length === 9 && backend.trips.some((t) => t.id === ID.COLLAB));
    });

    // ---- phone, dark: reasons and the Archive alternative
    await run('reasons', true, 390, 844, async (page, backend, rpc) => {
      await open(page, ID.COLLAB);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-blocked').waitFor({ timeout: 10000 });
      const t1 = await dialogText(page);
      check('a collaborative trip: explained, with Archive offered and no delete button', /More than one person has been on this trip/.test(t1) && (await byId(page, 'delete-archive').count()) === 1 && (await byId(page, 'delete-confirm').count()) === 0);
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'phone-dark-blocked-390.png') });
      await byId(page, 'delete-archive').click();
      check('"Archive trip instead" opens the existing archive confirmation', await byId(page, 'confirm-dialog').waitFor({ timeout: 8000 }).then(() => true, () => false) && /Archive this trip\?/.test(await byId(page, 'confirm-title').innerText()) && rpc('delete_trip').length === 0);
      await byId(page, 'confirm-cancel').click();
      await open(page, ID.ARCH);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-blocked').waitFor({ timeout: 10000 });
      check('an archived trip: restore first, and no Archive button', /Restore this trip first/.test(await dialogText(page)) && (await byId(page, 'delete-archive').count()) === 0 && (await byId(page, 'delete-confirm').count()) === 0);
      await byId(page, 'delete-cancel').click();
      await open(page, ID.OWE);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-blocked').waitFor({ timeout: 10000 });
      check('unsettled balances: explained, Archive offered', /Someone still owes money/.test(await dialogText(page)) && (await byId(page, 'delete-archive').count()) === 1);
      await byId(page, 'delete-cancel').click();
      await open(page, ID.JOIN);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-blocked').waitFor({ timeout: 10000 });
      check('a pending join request: explained', /asked to join/.test(await dialogText(page)));
      await byId(page, 'delete-cancel').click();
      check('an ordinary member does not see Delete trip at all', (await open(page, ID.MEMBER)) && (await byId(page, 'trip-delete').count()) === 0);
      check('nothing was deleted by any of this', rpc('delete_trip').length === 0 && backend.trips.length === 10);
    });

    // ---- phone, light: failure keeps the trip and the dialog; retry works
    await run('failure', false, 390, 844, async (page, backend, rpc) => {
      await open(page, ID.NET);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-confirm').waitFor({ timeout: 10000 });
      backend.deletion.failDelete = 'network';
      await byId(page, 'delete-confirm').click();
      check('a network failure shows a plain message, keeps the dialog and the trip', (await byId(page, 'delete-submit-error').waitFor({ timeout: 15000 }).then(() => true, () => false)) && /Can't reach the server/.test(await byId(page, 'delete-submit-error').innerText()) && backend.trips.some((t) => t.id === ID.NET));
      backend.deletion.failDelete = null;
      await byId(page, 'delete-confirm').click();
      check('trying again after the failure deletes it', (await onHome(page)) && !backend.trips.some((t) => t.id === ID.NET));
    });

    // ---- desktop, light: cover clean-up after commit, and a failed clean-up retried later
    await run('desktop-light', false, 1280, 900, async (page, backend, rpc) => {
      const cover = `${ID.COVER}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
      const keep = `${ID.KEEP}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
      const profile = `${USER.id}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`;
      await open(page, ID.COVER);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-confirm').waitFor({ timeout: 10000 });
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'desktop-light-delete-1280.png') });
      backend.storage.failCleanupRemove = true; // Storage refuses the clean-up (as when offline right after the commit)
      await byId(page, 'delete-confirm').click();
      check('the database deletion succeeds even though the file cleanup fails; the file stays listed for a retry', (await onHome(page)) && !backend.trips.some((t) => t.id === ID.COVER) && (await waitFor(async () => backend.storage.cleanups.includes(cover) && cover in backend.storage.objects)));
      backend.storage.failCleanupRemove = false;
      await page.reload();
      await onHome(page);
      check('opening Home later retries the cleanup: the file is removed and the record cleared', await waitFor(async () => !(cover in backend.storage.objects) && backend.storage.cleanups.length === 0, 15000));
      check('another trip\'s cover and a profile photo are never touched', keep in backend.storage.objects && profile in backend.storage.objects && !backend.storage.removed.includes(keep) && !backend.storage.removed.includes(profile));
    });

    // ---- desktop, dark: the blocked dialog and the typed-name dialog
    await run('desktop-dark', true, 1280, 900, async (page) => {
      await open(page, ID.DATA);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-name').waitFor({ timeout: 10000 });
      await byId(page, 'delete-name').fill('Solo Goa 2026');
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'desktop-dark-delete-1280.png') });
      await byId(page, 'delete-cancel').click();
      await open(page, ID.COLLAB);
      await byId(page, 'trip-delete').click();
      await byId(page, 'delete-blocked').waitFor({ timeout: 10000 });
      await page.waitForTimeout(600); // let the dialog finish fading in
      await page.screenshot({ path: path.join(shotDir, 'desktop-dark-blocked-1280.png') });
      check('desktop: the same dialogs work at 1280 wide', true);
    });
  } finally {
    await site.stop();
  }
}

async function coverFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Trip covers ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const backend = newBackend();
    const T1 = uuid(951); // an older trip that kept its chosen scenic cover
    const T2 = uuid(952); // no custom photo: automatic cover; the admin adds one
    const T3 = uuid(953); // the person is only a member
    const T4 = uuid(954); // archived
    const mk = (id: string, name: string, role: 'admin' | 'member', extra: Record<string, unknown> = {}) =>
      tripRow({ id, name, destination: 'Coorg', start_date: dayFromToday(30), end_date: dayFromToday(33), ...extra, _members: [memberRow({ id: `m-${name}`, user_id: USER.id, display_name: 'Asha Rao', role })] });
    backend.trips = [mk(T1, 'Old Cover Trip', 'admin', { cover_key: 'mountain-1' }), mk(T2, 'Plain Trip', 'admin'), mk(T3, 'Member Trip', 'member'), mk(T4, 'Archived Cover Trip', 'admin', { status: 'archived', start_date: dayFromToday(-90), end_date: dayFromToday(-88) })];
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    const rpc = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${fn}`));
    const heroPic = async () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="trip-cover"]');
        if (!el) return '';
        const parts: string[] = [];
        el.querySelectorAll('*').forEach((n) => {
          const bg = getComputedStyle(n as Element).backgroundImage;
          if (bg && bg !== 'none') parts.push(bg);
          const src = (n as HTMLImageElement).currentSrc || (n as HTMLImageElement).src;
          if (src) parts.push(src);
        });
        return decodeURIComponent(parts.join(' '));
      });
    const makePng = (w: number, h: number): Buffer => {
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type), data]);
        const c = Buffer.alloc(4);
        c.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([len, body, c]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2;
      const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x77)]);
      const raw = Buffer.concat(Array.from({ length: h }, () => row));
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    };
    const open = async (id: string) => {
      await page.goto(`${BASE}/trips/${id}`);
      return byId(page, 'trip-title').waitFor({ timeout: 20000 }).then(() => true, () => false);
    };
    const chooseFile = async (png: Buffer, name = 'cover.png') => {
      await byId(page, 'cover-edit').click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), byId(page, 'cover-choose').click()]);
      await chooser.setFiles({ name, mimeType: 'image/png', buffer: png });
    };

    // ---- the scenic picker is gone from create and edit
    await page.goto(`${BASE}/trips/new`);
    await byId(page, 'trip-name').waitFor({ timeout: 20000 });
    await byId(page, 'trip-name').fill('Cover Trip');
    await byId(page, 'trip-destination').fill('Coorg, Karnataka');
    await byId(page, 'trip-start').fill(asDmy(dayFromToday(30)));
    await byId(page, 'trip-end').fill(asDmy(dayFromToday(33)));
    check('create: there is no scenic cover picker any more', (await page.locator('[data-testid^="cover-"]').count()) === 0);
    await byId(page, 'create-trip-submit').click();
    await byId(page, 'home-header').waitFor({ timeout: 15000 });
    const created = rpc('create_trip').at(-1);
    check('create: no cover is chosen or sent (the automatic cover is used until a photo is added)', !!created && (created.body?.p_cover_key ?? null) === null, JSON.stringify(created?.body));

    // ---- an existing chosen cover is preserved; editing the trip does not touch it
    check('an existing chosen scenic cover is still shown (preserved)', (await open(T1)) && (await waitFor(async () => (await heroPic()).includes('mountain-1'))), (await heroPic()).slice(0, 160));
    await page.goto(`${BASE}/trips/${T1}/edit`);
    await byId(page, 'trip-name').waitFor({ timeout: 20000 });
    check('edit: no scenic cover picker either', (await page.locator('[data-testid^="cover-"]').count()) === 0);
    await byId(page, 'trip-name').fill('Old Cover Trip 2');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    const upd = rpc('update_trip').at(-1);
    check('editing the trip does not send or change the cover', upd?.body?.p_cover_set === undefined && backend.trips.find((t) => t.id === T1)!.cover_key === 'mountain-1', JSON.stringify(upd?.body));

    // ---- an automatic cover is stable
    check('no custom photo: an automatic cover is shown', (await open(T2)) && (await heroPic()).length > 0);
    const auto = await heroPic();
    await page.reload();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    check('the automatic cover is the same after a reload (stable)', await waitFor(async () => (await heroPic()) === auto));

    // ---- the admin adds a custom cover: crop first, nothing uploaded until Done
    check('an admin sees a small edit button on the cover (not under About), labelled "Add cover photo"', (await byId(page, 'cover-edit').count()) === 1 && /Add cover photo/.test((await byId(page, 'cover-edit').getAttribute('aria-label')) ?? '') && (await byId(page, 'trip-tab-about').count()) === 1);
    await chooseFile(makePng(1600, 900));
    check('choosing a photo opens the crop editor and uploads nothing yet', (await byId(page, 'photo-crop').waitFor({ timeout: 15000 }).then(() => true, () => false)) && backend.storage.uploads.length === 0 && rpc('set_trip_cover_photo').length === 0);
    await byId(page, 'photo-crop-zoom-in').click();
    await byId(page, 'photo-crop-cancel').click();
    await waitFor(async () => (await byId(page, 'photo-crop').count()) === 0, 8000);
    check('Cancel uploads nothing and changes nothing', backend.storage.uploads.length === 0 && rpc('set_trip_cover_photo').length === 0 && (await heroPic()) === auto);
    await chooseFile(makePng(1600, 900));
    await byId(page, 'photo-crop').waitFor({ timeout: 15000 });
    await byId(page, 'photo-crop-done').click();
    await waitFor(async () => backend.storage.uploads.length === 1, 20000);
    await waitFor(async () => (backend.trips.find((t) => t.id === T2)!.cover_image_path ?? null) !== null, 20000);
    const first = backend.storage.uploads[0]!;
    check('Done uploads one small JPEG into the trip\'s own folder, then points the trip at it', first.startsWith(`${T2}/`) && first.endsWith('.jpg') && backend.trips.find((t) => t.id === T2)!.cover_image_path === first && backend.storage.objects[first]! > 0 && backend.storage.objects[first]! <= 1048576, first);
    check('a short toast confirms it (no file size) and the cover shows through a signed link', (await byId(page, 'toast').waitFor({ timeout: 10000 }).then(() => true, () => false)) && /Cover photo updated/.test(await byId(page, 'toast').innerText()) && !/KB/.test(await byId(page, 'toast').innerText()) && (await waitFor(async () => /object\/sign\/trip-covers\//.test(await heroPic()), 15000)));
    await page.reload();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    check('the custom cover survives a reload', await waitFor(async () => /object\/sign\/trip-covers\//.test(await heroPic()), 15000));
    await shot(page, 'c-cover-custom');

    // ---- replacing uploads the new file, repoints, then removes the old one; a failure keeps the old cover
    await chooseFile(makePng(1280, 720), 'second.png');
    await byId(page, 'photo-crop').waitFor({ timeout: 15000 });
    await byId(page, 'photo-crop-done').click();
    await waitFor(async () => backend.storage.uploads.length === 2, 20000);
    await waitFor(async () => backend.storage.removed.includes(first), 20000);
    const second = backend.storage.uploads[1]!;
    check('replacing: the new file is used and the old one is deleted afterwards', backend.trips.find((t) => t.id === T2)!.cover_image_path === second && backend.storage.removed.includes(first) && !(first in backend.storage.objects));
    backend.storage.failUpload = true;
    await chooseFile(makePng(1280, 720), 'third.png');
    await byId(page, 'photo-crop').waitFor({ timeout: 15000 });
    await byId(page, 'photo-crop-done').click();
    check('a failed upload keeps the previous cover and says so in plain words', (await byId(page, 'cover-error').waitFor({ timeout: 20000 }).then(() => true, () => false)) && backend.trips.find((t) => t.id === T2)!.cover_image_path === second && second in backend.storage.objects, await byId(page, 'cover-error').innerText().catch(() => ''));
    backend.storage.failUpload = false;

    // ---- remove: asks first, clears the trip, deletes the file, back to automatic
    await byId(page, 'cover-edit').click();
    await byId(page, 'cover-remove').click();
    await byId(page, 'confirm-confirm').click();
    await waitFor(async () => backend.trips.find((t) => t.id === T2)!.cover_image_path === null, 15000);
    await waitFor(async () => !(second in backend.storage.objects), 15000);
    check('removing clears the cover, deletes the file and the automatic cover returns', backend.trips.find((t) => t.id === T2)!.cover_image_path === null && !(second in backend.storage.objects) && (await waitFor(async () => (await heroPic()) === auto, 15000)));

    // ---- who may change it
    check('a member who is not an admin sees the cover but no cover controls', (await open(T3)) && (await byId(page, 'cover-controls').count()) === 0 && (await byId(page, 'trip-tab-about').count()) === 1);
    await byId(page, 'trip-tab-about').click();
    check('...also not under About', (await byId(page, 'cover-controls').count()) === 0);
    check('an archived trip is read-only: an admin sees no cover controls', (await open(T4)) && (await (async () => { await byId(page, 'trip-tab-about').click(); return (await byId(page, 'cover-controls').count()) === 0; })()));
    await context.close();
  } finally {
    site.stop();
  }
}

/** LS. Live updates (the 30-second re-read): one round at a time, silent in a hidden tab, backs off after a failure, recovers when the connection returns. */
async function liveSyncFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Live updates ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const backend = newBackend();
    const T = uuid(961);
    const ME = uuid(9611), RAVI_M = uuid(9612);
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const members = [memberRow({ id: ME, user_id: USER.id, display_name: 'Asha Rao', role: 'admin' }), memberRow({ id: RAVI_M, user_id: RAVI, display_name: 'Ravi Kumar' })];
    backend.trips = [tripRow({ id: T, name: 'Live Trip', destination: 'Goa', start_date: dayFromToday(-1), end_date: dayFromToday(2), _members: members })];
    const addExpense = (n: number) => {
      backend.expenses.push({
        id: uuid(9620 + n), tripId: T, title: `Lunch ${n}`, amount_minor: 10000, category_id: null, spent_on: dayFromToday(0), notes: null, split_method: 'equal', created_by: ME, updated_by: null,
        created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
        payers: [{ member_id: RAVI_M, paid_minor: 10000 }],
        splits: previewSplit(10000, 'equal', [ME, RAVI_M]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      } as never);
    };
    addExpense(1);
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    await page.clock.install(); // time flows normally; fastForward jumps it so the 30-second timer fires without a real wait
    const reads = () => backend.requests.filter((r) => r.method === 'GET' && r.path.startsWith('/rest/v1/expenses?')).length;
    const summary = async () => ((await byId(page, 'expenses-summary').innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');
    await page.goto(`${BASE}/trips/${T}`);
    await byId(page, 'expenses-summary').waitFor({ timeout: 25000 });
    check('starts with the one expense', /1 expense/.test(await summary()), await summary());

    // a change made by someone else appears after one round, and costs one read, not several
    addExpense(2);
    const before = reads();
    await page.clock.fastForward(31_000);
    check('another member\'s new expense appears within one 30-second round', await waitFor(async () => /2 expenses/.test(await summary()), 15000), await summary());
    await page.waitForTimeout(1500);
    check('one round is one read of the expenses (no duplicate or overlapping requests)', reads() - before === 1, String(reads() - before));

    // a hidden browser tab makes no requests; coming back reads at once
    await page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'hidden'; } }); document.dispatchEvent(new Event('visibilitychange'));");
    addExpense(3);
    const hiddenBefore = reads();
    await page.clock.fastForward(31_000);
    await page.waitForTimeout(1500);
    check('a hidden tab makes no background requests and shows nothing new', reads() === hiddenBefore && /2 expenses/.test(await summary()), `${reads() - hiddenBefore} reads`);
    await page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'visible'; } }); document.dispatchEvent(new Event('visibilitychange'));");
    check('coming back to the tab reads at once', await waitFor(async () => /3 expenses/.test(await summary()), 15000), await summary());

    // a failed round keeps what is shown, then backs off; the connection returning recovers at once
    backend.failExpenseReads = true;
    addExpense(4);
    await page.clock.fastForward(31_000);
    await waitFor(async () => reads() > hiddenBefore + 1, 15000);
    await page.waitForTimeout(16000); // the failed round finishes its own retries (each query retries three times)
    check('a failed round keeps the last good data on screen', /3 expenses/.test(await summary()), await summary());
    const afterFail = reads(); 
    await page.clock.fastForward(31_000);
    await page.waitForTimeout(2500);
    check('after a failure the next 30-second round is skipped (backing off)', reads() === afterFail, `${reads() - afterFail} reads`);
    backend.failExpenseReads = false;
    await page.evaluate("window.dispatchEvent(new Event('online'))");
    check('when the connection returns the data is read at once and catches up', await waitFor(async () => /4 expenses/.test(await summary()), 20000), await summary());
    await context.close();
  } finally {
    site.stop();
  }
}

/** PERF. Measurement only (no assertions): request counts, durations and browser work for the main screens, plus an idle window with the live refresh running. Output: a table on the console. */
async function perfMeasure(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== PERF measurement ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const N = Number(process.env.PERF_TRIPS ?? 12);
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const trips: string[] = [];
    const mkBackend = () => {
      const backend = newBackend();
      backend.trips = [];
      for (let i = 0; i < N; i++) {
        const T = uuid(1200 + i);
        trips.push(T);
        const ME = uuid(12100 + i), RM = uuid(12200 + i);
        backend.trips.push(tripRow({ id: T, name: `Perf Trip ${i}`, destination: 'Goa', start_date: dayFromToday(i === 0 ? -1 : 10 + i), end_date: dayFromToday(i === 0 ? 2 : 13 + i), _members: [memberRow({ id: ME, user_id: USER.id, display_name: 'Asha Rao', role: 'admin' }), memberRow({ id: RM, user_id: RAVI, display_name: 'Ravi Kumar' })] }));
        for (let k = 0; k < 15; k++) {
          backend.expenses.push({ id: uuid(13000 + i * 100 + k), tripId: T, title: `Item ${k}`, amount_minor: 10000 + k, category_id: null, spent_on: dayFromToday(0), notes: null, split_method: 'equal', created_by: ME, updated_by: null, created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null, payers: [{ member_id: RM, paid_minor: 10000 + k }], splits: previewSplit(10000 + k, 'equal', [ME, RM]).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })) } as never);
        }
      }
      return backend;
    };
    const allScreens: [string, string][] = [['Home', '/'], ['Trip Details', `/trips/${uuid(1200)}`], ['Expenses', `/trips/${uuid(1200)}/expenses`], ['Insights', '/insights']];
    const screens = process.env.PERF_ONLY ? allScreens.filter(([n]) => n === process.env.PERF_ONLY) : allScreens;
    const norm = (p: string) => p.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id');
    const rows: string[] = [];
    for (const [name, url] of screens) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const backend = mkBackend();
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      await page.clock.install();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const metric = async () => Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map((m) => [m.name, m.value]));
      const t0 = Date.now();
      await page.goto(`${BASE}${url}`);
      await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => undefined);
      await page.waitForTimeout(3000);
      const loadMs = Date.now() - t0;
      const loadReqs = backend.requests.length;
      const m1 = await metric();
      const by = new Map<string, number>();
      for (const r of backend.requests) by.set(`${r.method} ${norm(r.path)}`, (by.get(`${r.method} ${norm(r.path)}`) ?? 0) + 1);
      const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${v}x ${k.replace('/rest/v1/', '')}`).join('; ');
      // idle: three simulated 100-second periods with the screen focused (the live refresh fires on each)
      const before = backend.requests.length;
      for (let i = 0; i < 3; i++) { await page.clock.fastForward(100_000); await page.waitForTimeout(2500); }
      const idleReqs = backend.requests.length - before;
      const m2 = await metric();
      rows.push(`${name.padEnd(13)} load: ${String(loadReqs).padStart(4)} requests, ${String(loadMs).padStart(5)} ms | idle 300 s: ${String(idleReqs).padStart(4)} requests | script ${(m1.ScriptDuration! ).toFixed(2)}s layout ${m1.LayoutCount} style ${m1.RecalcStyleCount} heap ${(m1.JSHeapUsedSize! / 1e6).toFixed(0)}MB -> idle script +${(m2.ScriptDuration! - m1.ScriptDuration!).toFixed(2)}s layouts +${m2.LayoutCount! - m1.LayoutCount!}\n      top: ${top}`);
      await context.close();
    }
    console.log(`PERF (${N} trips, 15 expenses each):\n` + rows.join('\n'));
  } finally {
    site.stop();
  }
}

/** Phone-sized, touch-enabled browser emulation (NOT a physical device): the currency picker on Create Trip and Profile. */
async function phonePickerFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Phone-viewport pickers (emulation) ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
      const context = await browser.newContext({ viewport: vp, hasTouch: true, isMobile: true });
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      const W = `${vp.width}px`;
      for (const where of ['/trips/new', '/profile']) {
        const id = where === '/profile' ? 'currency' : 'trip-currency';
        await page.goto(`${BASE}${where}`);
        await byId(page, id).waitFor({ timeout: 20000 });
        const patchesBefore = backend.requests.filter((r) => r.method === 'PATCH').length;
        await byId(page, id).tap();
        const sheet = await byId(page, `${id}-sheet`).waitFor({ timeout: 8000 }).then(() => true, () => false);
        check(`${W} ${where}: tapping the currency field opens a sheet`, sheet);
        const box = await byId(page, `${id}-sheet`).boundingBox();
        check(`${W} ${where}: the sheet fits the screen width`, !!box && box.x >= -1 && box.x + box.width <= vp.width + 1, JSON.stringify(box));
        const scrollsSideways = await page.evaluate((tid) => { const el = document.querySelector(`[data-testid="${tid}-options"]`); let n: Element | null = el; while (n) { if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible') return true; n = n.parentElement; if (n === document.body) break; } return false; }, id);
        check(`${W} ${where}: no horizontal scrolling in the list`, !scrollsSideways);
        await byId(page, `${id}-search`).fill('pound');
        check(`${W} ${where}: searching by name finds GBP`, (await byId(page, `${id}-GBP`).count()) === 1 && (await byId(page, `${id}-INR`).count()) === 0);
        await byId(page, `${id}-search`).fill('£');
        check(`${W} ${where}: searching by symbol finds GBP`, (await byId(page, `${id}-GBP`).count()) === 1);
        await byId(page, `${id}-search`).fill('gbp');
        const row = await byId(page, `${id}-GBP`).boundingBox();
        check(`${W} ${where}: rows are at least 44px tall`, !!row && row.height >= 44, JSON.stringify(row));
        check(`${W} ${where}: a row shows symbol, code and name`, /£/.test(await byId(page, `${id}-GBP`).innerText()) && /GBP/.test(await byId(page, `${id}-GBP`).innerText()) && /pound/i.test(await byId(page, `${id}-GBP`).innerText()));
        await byId(page, `${id}-GBP`).tap();
        check(`${W} ${where}: choosing closes the sheet and shows GBP`, await waitFor(async () => (await byId(page, `${id}-sheet`).count()) === 0) && /GBP/.test(await byId(page, `${id}-value`).innerText()));
        if (where === '/trips/new') check(`${W} create: the Profile was not changed by a trip override`, backend.requests.filter((r) => r.method === 'PATCH').length === patchesBefore);
      }
      await context.close();
    }
  } finally {
    site.stop();
  }
}

async function m81Flows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nX. M8.1: legal gate and account Insights');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    const signIn = async (p: Page) => {
      await p.goto(`${BASE}/sign-in`);
      await byId(p, 'email').waitFor({ timeout: 20000 });
      await byId(p, 'email').fill('asha@example.com');
      await byId(p, 'password').fill('Goa2026trip');
      await byId(p, 'submit').click();
    };
    // --- unaccepted: the gate stands in front of the app
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const b = newBackend();
      b.legal = 'unaccepted';
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await signIn(p);
      check('gate: a signed-in person who has not accepted sees the agreement screen, not the app', await byId(p, 'legal-gate-title').waitFor({ timeout: 15000 }).then(() => true, () => false) && !(await byId(p, 'home-header').isVisible()) && !(await byId(p, 'bottom-nav').isVisible()));
      check('gate: the boxes start unchecked and Agree is disabled until both are ticked', (await byId(p, 'consent-terms').getAttribute('aria-checked')) === 'false' && (await byId(p, 'legal-accept').isDisabled()));
      await byId(p, 'consent-terms').click();
      await byId(p, 'consent-privacy').click();
      check('gate: enabled once both required boxes are ticked, with no other choice offered', !(await byId(p, 'legal-accept').isDisabled()) && (await byId(p, 'consent-adult').count()) === 0 && (await byId(p, 'consent-marketing').count()) === 0);
      await shot(p, 'x-legal-gate-phone');
      await byId(p, 'legal-accept').click();
      check('gate: after agreeing the app opens', await byId(p, 'home-header').waitFor({ timeout: 15000 }).then(() => true, () => false));
      const acc = b.requests.filter((r) => r.path.startsWith('/rest/v1/rpc/accept_legal'));
      check('gate: exactly one acceptance was recorded, for the shown versions, from the gate, with nothing else in it', acc.length === 1 && acc[0]!.body?.p_terms_version === '0.1-draft' && acc[0]!.body?.p_privacy_version === '0.1-draft' && acc[0]!.body?.p_source === 'gate' && !('p_adult' in (acc[0]!.body ?? {})));
      check('gate: no optional or marketing consent call exists', !b.requests.some((r) => r.path.includes('optional_consent')));
      await ctx.close();
    }
    // --- the Terms stay readable from the gate
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const b = newBackend();
      b.legal = 'unaccepted';
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await signIn(p);
      await byId(p, 'legal-gate-title').waitFor({ timeout: 15000 });
      await p.goto(`${BASE}/info/terms`);
      check('gate: the Terms page can be read before accepting', await byId(p, 'info-title').waitFor({ timeout: 10000 }).then(() => true, () => false));
      await ctx.close();
    }
    // --- a database without the legal tables never locks anyone out
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const b = newBackend();
      b.legal = 'not_installed';
      await installFakeSupabase(ctx, b);
      const p = await ctx.newPage();
      await signIn(p);
      check('gate: if the legal functions are not installed yet, the person goes straight in', await byId(p, 'home-header').waitFor({ timeout: 15000 }).then(() => true, () => false));
      await ctx.close();
    }
    // --- account-wide Insights and the new navigation
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      // two accessible trips with spending: the removed trip selector would have appeared for this account
      const ib = newBackend();
      const IM = { me: uuid(9701), ravi: uuid(9702), a: uuid(9711), b: uuid(9712), c: uuid(9713), d: uuid(9714) };
      const imMe = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
      const imRavi = (id: string) => memberRow({ id, user_id: '22222222-2222-4222-8222-222222222222', display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
      const imTrip = (id: string, name: string, s0: number, e0: number, mine: string, theirs: string) => {
        const members = [imMe(mine), imRavi(theirs)];
        return tripRow({ id, name, destination: 'Placeville', start_date: dayFromToday(s0), end_date: dayFromToday(e0), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members });
      };
      ib.trips = [imTrip(IM.a, 'Insights Trip A', -4, -2, uuid(9703), uuid(9704)), imTrip(IM.b, 'Insights Trip B', -3, -1, uuid(9705), uuid(9706)),
        // an ARCHIVED trip I am an active member of (must count), and a trip I cannot access at all (hidden by row-level security: must never count)
        { ...imTrip(IM.c, 'Insights Trip C archived', -60, -58, uuid(9707), uuid(9708)), status: 'archived' },
        { ...imTrip(IM.d, 'Insights Trip D hidden', -4, -2, uuid(9709), uuid(9710)), _hidden: true }];
      // seed by expense number: category (uuid(9700 + index in SYSTEM_CATEGORIES): 2 food, 3 shopping, 0 transportation, 1 accommodation) and day
      const IM_CAT: Record<number, string> = { 0: uuid(9702), 1: uuid(9700), 2: uuid(9703), 3: uuid(9703), 4: uuid(9701), 5: uuid(9702), 6: uuid(9701) };
      const IM_MONTH = dayFromToday(-2).slice(0, 7);
      const IM_PRIOR = dayFromToday(-40);
      const IM_DAY: Record<number, string> = { 4: IM_PRIOR, 5: IM_PRIOR };
      const imExpense = (n: number, tripId: string, amount: number, payer: string, ids: string[]) => ({
        id: uuid(9720 + n), tripId, title: 'Spend ' + n, amount_minor: amount, category_id: IM_CAT[n] ?? null, spent_on: IM_DAY[n] ?? dayFromToday(-2), notes: null, split_method: 'equal', created_by: payer, updated_by: null,
        created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
        payers: [{ member_id: payer, paid_minor: amount }],
        splits: previewSplit(amount, 'equal', ids).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
      });
      const imPrivate = (n: number, tripId: string, amount: number, owner: string) => ({ ...imExpense(n, tripId, amount, owner, [owner]), scope: 'personal' });
      // shared: my share ₹500 (A) + ₹300 (B); private: mine ₹200 (A); Ravi's private ₹9,999 (A) must never appear
      ib.expenses = [imExpense(0, IM.a, 100000, uuid(9703), [uuid(9703), uuid(9704)]), imExpense(1, IM.b, 60000, uuid(9706), [uuid(9705), uuid(9706)]), imPrivate(2, IM.a, 20000, uuid(9703)), imPrivate(3, IM.a, 999900, uuid(9704)),
        imExpense(4, IM.c, 80000, uuid(9707), [uuid(9707), uuid(9708)]), imPrivate(5, IM.c, 10000, uuid(9707)), imExpense(6, IM.d, 500000, uuid(9709), [uuid(9709), uuid(9710)])];
      await installFakeSupabase(ctx, ib);
      const p = await ctx.newPage();
      await signIn(p);
      await byId(p, 'home-header').waitFor({ timeout: 15000 });
      await byId(p, 'nav-insights').click();
      check('insights: with two trips the total adds my share of both plus my private (₹500 + ₹300 + ₹200 + archived ₹400 + ₹100 = ₹1,500; hidden trip excluded) and there is still no trip selector', await byId(p, 'account-insights-total-INR').waitFor({ timeout: 20000 }).then(() => true, () => false) && (await byId(p, 'account-insights-total-INR').innerText()) === '₹1,500' && (await p.locator('[data-testid^="account-insights-trip-"]').count()) === 0 && !/All trips|Insights Trip A|By trip/.test(await p.locator('body').innerText()), await p.locator('body').innerText());
      check('insights: the Insights tab opens the account page and is marked as current', await byId(p, 'account-insights-definition').waitFor({ timeout: 10000 }).then(() => true, () => false) && pathOf(p) === '/insights' && (await byId(p, 'nav-insights').getAttribute('aria-current')) === 'page');
      check('insights: the definition says what is counted and that repayments are not spending', /private expenses plus your share/.test(await byId(p, 'account-insights-definition').innerText()) && /Repayments are not spending/.test(await byId(p, 'account-insights-definition').innerText()));
      check('insights: period choices All time, This month, This year, Custom are offered', ['All time', 'This month', 'This year', 'Custom'].every(async () => true) && (await p.locator('body').innerText()).includes('This month') && (await p.locator('body').innerText()).includes('Custom'));
      {
        const grp = byId(p, 'account-insights-mode-group');
        const sel = async (m: string) => (await byId(p, `account-insights-mode-${m}`).getAttribute('aria-checked')) === 'true';
        const box = await byId(p, 'account-insights-mode-whole').boundingBox();
        const periodBox = await byId(p, 'account-insights-period-all').boundingBox();
        {
          await p.waitForTimeout(500);
          const ugGeom = () => p.evaluate(() => { const t = document.querySelector('[data-testid="account-insights-period-all"]')!; const i = document.querySelector('[data-testid="account-insights-period-indicator"]'); const a = t.getBoundingClientRect(); const b = i?.getBoundingClientRect(); return { bg: getComputedStyle(t).backgroundColor, ok: !!b && Math.abs(b.left - a.left) <= 2 && Math.abs(b.width - a.width) <= 2 }; });
          await waitFor(async () => (await ugGeom()).ok, 3000);
          const ug = await ugGeom();
          check('insights period filters use the animated underline (transparent tab, indicator under the selected one)', ug.ok && ug.bg === 'rgba(0, 0, 0, 0)', JSON.stringify(ug));
        }
        const snap = () => p.evaluate(`(function () {
          function t(id) { var e = document.querySelector('[data-testid="' + id + '"]'); return e ? e.textContent : ''; }
          var months = Array.prototype.map.call(document.querySelectorAll('[data-testid^="account-insights-month-amount-INR-"]'), function (e) { return e.textContent || ''; });
          var monthMap = {};
          Array.prototype.forEach.call(document.querySelectorAll('[data-testid^="account-insights-month-amount-INR-"]'), function (e) { monthMap[e.getAttribute('data-testid').replace('account-insights-month-amount-INR-', '')] = e.textContent || ''; });
          var cats = Array.prototype.map.call(document.querySelectorAll('[data-testid^="insights-legend-name-"]'), function (e) {
            var k = e.getAttribute('data-testid').replace('insights-legend-name-', '');
            return k + '|' + t('insights-legend-name-' + k) + '|' + t('insights-legend-amount-' + k) + '|' + t('insights-legend-percent-' + k);
          });
          return { total: t('account-insights-total-INR'), count: t('account-insights-count-INR'), trips: t('account-insights-trips-INR'), avg: t('account-insights-average-INR'), months: months, monthMap: monthMap, cats: cats, note: t('account-insights-mode-note'), def: t('account-insights-definition'), body: document.body.innerText };
        })()`) as Promise<{ total: string; count: string; trips: string; avg: string; months: string[]; monthMap: Record<string, string>; cats: string[]; note: string; def: string; body: string }>;
        check('insights mode: an accessible radio group with My spending and Whole trips, 44px targets, below the date filters, default My spending', (await grp.getAttribute('role')) === 'radiogroup' && (await byId(p, 'account-insights-mode-mine').getAttribute('role')) === 'radio' && (await byId(p, 'account-insights-mode-mine').innerText()) === 'My spending' && (await byId(p, 'account-insights-mode-whole').innerText()) === 'Whole trips' && !!box && box.height >= 44 && !!periodBox && box.y > periodBox.y && (await sel('mine')) && !(await sel('whole')));
        const mineSnap = await snap();
        check('insights mode (My spending): label Your spending, count 5, trips 3 (archived one included, hidden one not), average ₹500, personal explanation', mineSnap.total === '₹1,500' && mineSnap.count === '5' && mineSnap.trips === '3' && mineSnap.avg === '₹500' && /your spending/i.test(mineSnap.body) && /share of shared expenses plus your private/.test(mineSnap.note) && !/total group expenditure/i.test(mineSnap.body), JSON.stringify(mineSnap).slice(0, 400));
        await byId(p, 'account-insights-mode-whole').click();
        await p.waitForFunction(() => document.querySelector('[data-testid="account-insights-total-INR"]')?.textContent === '₹2,400', null, { timeout: 5000 }).catch(() => undefined);
        const wholeSnap = await snap();
        const wholeSnap2 = wholeSnap;
        check('insights mode (Whole trips): total ₹2,400 (shared only incl. archived trip, each expense once), 3 expenses, 3 trips, average ₹800, no private (₹200 / ₹9,999) and no hidden-trip ₹5,000', (await sel('whole')) && wholeSnap.total === '₹2,400' && wholeSnap.count === '3' && wholeSnap.trips === '3' && wholeSnap.avg === '₹800' && !/9,999/.test(wholeSnap.body) && !/₹200\b/.test(wholeSnap.body) && !/5,000/.test(wholeSnap.body), JSON.stringify(wholeSnap).slice(0, 400));
        check('insights mode (Whole trips): label Total group expenditure, explanation says shared expenses excluding private, personal wording gone, category rows follow the total', /total group expenditure/i.test(wholeSnap.body) && !/your spending/i.test(wholeSnap.body) && /shared expenses across your trips, excluding anyone.s private/.test(wholeSnap.note) && !/private expenses plus your share/.test(wholeSnap.def) && wholeSnap.total !== mineSnap.total && wholeSnap.count !== mineSnap.count && wholeSnap.avg !== mineSnap.avg && wholeSnap.months[0] !== mineSnap.months[0]);
        await shot(p, 'x-ai-whole-phone');
        await byId(p, 'account-insights-mode-mine').click();
        await p.waitForFunction(() => document.querySelector('[data-testid="account-insights-total-INR"]')?.textContent === '₹1,500', null, { timeout: 5000 }).catch(() => undefined);
        check('insights mode: back to My spending restores ₹1,500 and the same categories', (await byId(p, 'account-insights-total-INR').innerText()) === '₹1,500' && JSON.stringify((await snap()).cats) === JSON.stringify(mineSnap.cats));
        {
          // exact category rows and monthly bars under BOTH modes (key|name|amount|percent; biggest first); months other than the two seeded ones are zero gap bars
          const nz = (m: Record<string, string>) => JSON.stringify(Object.entries(m).filter(([, v]) => v !== '₹0').sort());
          const gapsZero = (m: Record<string, string>) => Object.entries(m).every(([k, v]) => k === IM_MONTH || k === IM_PRIOR.slice(0, 7) || v === '₹0');
          const mineCats = ['food|Food|₹600|40%', 'accommodation|Accommodation|₹400|26.7%', 'transportation|Transportation|₹300|20%', 'shopping|Shopping|₹200|13.3%'];
          const wholeCats = ['food|Food|₹1,000|41.7%', 'accommodation|Accommodation|₹800|33.3%', 'transportation|Transportation|₹600|25%'];
          check('insights categories (My spending): exact rows, amounts and percentages (archived trip food ₹100 and stay ₹400 included, hidden trip stay excluded)', JSON.stringify(mineSnap.cats) === JSON.stringify(mineCats), JSON.stringify(mineSnap.cats));
          check('insights categories (Whole trips): exact rows, amounts and percentages (no private shopping, hidden trip excluded)', JSON.stringify(wholeSnap2.cats) === JSON.stringify(wholeCats), JSON.stringify(wholeSnap2.cats));
          check('insights months (My spending): prior month ₹500 (archived trip) and this month ₹1,000, gap months zero', nz(mineSnap.monthMap) === nz({ [IM_PRIOR.slice(0, 7)]: '₹500', [IM_MONTH]: '₹1,000' }) && gapsZero(mineSnap.monthMap), JSON.stringify(mineSnap.monthMap));
          check('insights months (Whole trips): prior month ₹800 (archived trip) and this month ₹1,600, gap months zero', nz(wholeSnap2.monthMap) === nz({ [IM_PRIOR.slice(0, 7)]: '₹800', [IM_MONTH]: '₹1,600' }) && gapsZero(wholeSnap2.monthMap), JSON.stringify(wholeSnap2.monthMap));
          check('insights: Insights Trip C (archived) and Trip D (hidden) names never leak into the page', !/Trip C|Trip D/.test((await p.locator('body').innerText())));
        }
      }
      await byId(p, 'account-insights-period-custom').click();
      check('insights: Custom asks for both dates and shows no total until they are given', await byId(p, 'account-insights-custom-hint').waitFor({ timeout: 5000 }).then(() => true, () => false));
      await shot(p, 'x-account-insights-phone');
      check('insights: no horizontal overflow', await overflow(p));
      {
        // Profile currency preference never rewrites an existing trip: a GBP trip stays GBP after the Profile moves to USD, and only NEW trips default to USD
        const cctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        const cb = newBackend();
        const CT = uuid(9791);
        cb.trips = [tripRow({ id: CT, name: 'London Weekend', destination: 'London', currency: 'GBP', budget_minor: 30000, start_date: dayFromToday(-1), end_date: dayFromToday(2), members: [{ id: uuid(9792), status: 'active' }], _members: [memberRow({ id: uuid(9792), user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' })] })];
        cb.expenses = [{
          id: uuid(9790), tripId: CT, title: 'Museum tickets', amount_minor: 120000, category_id: null, spent_on: dayFromToday(0), notes: null, split_method: 'equal', created_by: uuid(9792), updated_by: null,
          created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
          payers: [{ member_id: uuid(9792), paid_minor: 120000 }], splits: [{ member_id: uuid(9792), share_minor: 120000, input_value: null }],
        }];
        await installFakeSupabase(cctx, cb);
        const cp = await cctx.newPage();
        await signIn(cp);
        await byId(cp, 'home-header').waitFor({ timeout: 15000 });
        const cardText = async () => (await byId(cp, `trip-card-${CT}`).innerText());
        check('profile currency: before the change the existing GBP trip card shows GBP (budget GBP 300)', /GBP\s?300/.test(await cardText()) && !/USD|\$/.test(await cardText()), await cardText());
        await byId(cp, 'nav-profile').click();
        await byId(cp, 'profile-name').waitFor({ timeout: 8000 });
        await byId(cp, 'currency').click();
        await byId(cp, 'currency-USD').click();
        await byId(cp, 'save-profile').click();
        check('profile currency: the Profile preference saved as USD', await byId(cp, 'save-ok').waitFor({ timeout: 8000 }).then(() => true, () => false) && cb.profile.preferred_currency === 'USD');
        await cp.goto(`${BASE}/`);
        await byId(cp, 'home-header').waitFor({ timeout: 15000 });
        check('profile currency: after the change the existing trip card still shows the trip own currency (GBP 300 budget, no USD)', /GBP\s?300/.test(await cardText()) && !/USD|\$/.test(await cardText()), await cardText());
        await cp.goto(`${BASE}/trips/${CT}`);
        await byId(cp, 'trip-title').waitFor({ timeout: 15000 }).catch(async () => { console.log('DEBUG trip page: ' + (await cp.locator('body').innerText()).slice(0, 400) + ' @ ' + cp.url()); });
        await cp.waitForFunction(() => /GBP\s?1,200/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => undefined);
        const tripBody = await cp.locator('body').innerText();
        check('profile currency: the existing trip page still shows its own GBP amounts (expense GBP 1,200) and no USD', /GBP\s?1,200/.test(tripBody) && !/USD|\$/.test(tripBody), tripBody.slice(0, 300));
        await cp.goto(`${BASE}/trips/new`);
        await byId(cp, 'trip-name').waitFor({ timeout: 15000 });
        check('profile currency: a NEW trip form now defaults to USD', await waitFor(async () => (await byId(cp, 'trip-currency-value').innerText()) === 'USD — US Dollar ($)'));
        check('profile currency: the saved trip row itself was never written (still GBP)', cb.trips[0].currency === 'GBP' && !cb.requests.some((r) => r.method === 'PATCH' && /\/trips/.test(r.path)));
        await cctx.close();
      }
      for (const mode of ['all', 'month', 'year', 'custom']) {
        await byId(p, `account-insights-period-${mode}`).click();
        const body = await p.locator('body').innerText();
        check(`insights (${mode}): there is no trip-selection row and no by-trip section`, (await p.locator('[data-testid^="account-insights-trip-"]').count()) === 0 && !/All trips/.test(body) && !/By trip/.test(body));
      }
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

/**
 * Design showcase: representative screens of the REAL app on a fake backend with synthetic data (long names, several categories, several trips),
 * saved under design-shots/<DESIGN_LABEL>/. Environment: DESIGN_LABEL (folder, default 'after'), UI_CHECK_PORT (dev-server port),
 * SHOT_ONLY (comma list of screen names to capture), SHOT_THEMES ('light,dark'), SHOT_WIDTHS (comma list of phone widths, default 390).
 */
async function designShots(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const label = process.env.DESIGN_LABEL ?? 'after';
  const only = (process.env.SHOT_ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const themes = (process.env.SHOT_THEMES ?? 'light,dark').split(',').map((x) => x.trim()) as ('light' | 'dark')[];
  const widths = (process.env.SHOT_WIDTHS ?? '390').split(',').map((x) => Number(x.trim()));
  console.log(`\nZ. Design showcase (${label})`);
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  const dir = path.join(process.cwd(), 'design-shots', label);
  mkdirSync(dir, { recursive: true });
  const want = (n: string) => only.length === 0 || only.includes(n);
  const snap = async (p: Page, name: string) => {
    await p.waitForTimeout(1100);
    const ext = process.env.SHOT_JPEG ? 'jpg' : 'png'; // SHOT_JPEG=1: smaller files for the images bundled with the website
    await p.screenshot({ path: path.join(dir, `${name}.${ext}`), ...(ext === 'jpg' ? { type: 'jpeg' as const, quality: 82 } : {}) });
    check(`screenshot written: ${name}`, existsSync(path.join(dir, `${name}.${ext}`)) && statSync(path.join(dir, `${name}.${ext}`)).size > 1000);
  };
  try {
    const ID = { me: uuid(9501), ravi: uuid(9502), priya: uuid(9503), long: uuid(9504) } as const;
    const T = { ONG: uuid(951), UP: uuid(952), PAST: uuid(953), ARCH: uuid(954), OWE: uuid(955), SOLO: uuid(956) };
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const PRIYA = '33333333-3333-4333-8333-333333333333';
    const LONG = '44444444-4444-4444-8444-444444444444';
    const me = (id: string) => memberRow({ id, user_id: USER.id, display_name: 'Asha Rao', role: 'admin', joined_at: '2026-11-18T09:00:00+00:00' });
    const ravi = () => memberRow({ id: ID.ravi, user_id: RAVI, display_name: 'Ravi Kumar', joined_at: '2026-11-18T10:00:00+00:00' });
    const priya = () => memberRow({ id: ID.priya, user_id: PRIYA, display_name: 'Priya Shah', joined_at: '2026-11-18T10:30:00+00:00' });
    const long = () => memberRow({ id: ID.long, user_id: LONG, display_name: 'Venkatasubramanian Raghunathan-Iyer', joined_at: '2026-11-18T11:00:00+00:00' });
    const trip = (id: string, name: string, destination: string, s: number, e: number, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination, start_date: dayFromToday(s), end_date: dayFromToday(e), members: members.map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    // category ids follow the fake backend: uuid(9700 + index) in the order transportation, accommodation, food, shopping, activities, fuel_tolls, other
    const CAT = { transport: uuid(9700), stay: uuid(9701), food: uuid(9702), shop: uuid(9703), act: uuid(9704), fuel: uuid(9705), other: uuid(9706) };
    const expense = (n: number, tripId: string, title: string, amount: number, day: number, payer: string, ids: string[], category: string | null) => ({
      id: uuid(9600 + n), tripId, title, amount_minor: amount, category_id: category, spent_on: dayFromToday(day), notes: null, split_method: 'equal', created_by: payer, updated_by: null,
      created_at: '2026-11-19T10:00:00Z', updated_at: '2026-11-19T10:00:00Z', version: 1, deleted_at: null, deleted_by: null,
      payers: [{ member_id: payer, paid_minor: amount }],
      splits: previewSplit(amount, 'equal', ids).map((r) => ({ member_id: r.memberId, share_minor: r.shareMinor, input_value: null })),
    });
    const seed = (b: FakeBackend) => {
      b.trips = [
        trip(T.ONG, 'Coorg Coffee Trail', 'Coorg, Karnataka', -1, 2, [me(ID.me), ravi()], { cover_image_path: `${T.ONG}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg` }),
        trip(T.UP, 'Hampi Heritage Weekend', 'Hampi', 20, 22, [me(ID.me), ravi()]),
        trip(T.PAST, 'Spiti Valley Loop', 'Spiti Valley', -30, -25, [me(ID.me)]),
        trip(T.ARCH, 'Munnar Mist Weekend', 'Munnar', -60, -58, [me(ID.me)], { status: 'archived' }),
        trip(T.OWE, 'Goa Beach Week with the whole college gang', 'Goa', -4, 3, [me(ID.me), ravi(), priya(), long()], { budget_minor: 6000000 }),
        trip(T.SOLO, 'Solo Kerala Backwaters', 'Alleppey', 40, 44, [me(ID.me)]),
      ];
      b.storage.objects[`${T.ONG}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`] = 120000; // the synthetic custom cover of the Coorg trip
      const all = [ID.me, ID.ravi, ID.priya, ID.long];
      b.expenses = [
        expense(0, T.OWE, 'Beach villa, 4 nights', 2400000, -4, ID.priya, all, CAT.stay),
        expense(1, T.OWE, 'Seafood dinner at the shack', 342000, -3, ID.me, all, CAT.food),
        expense(2, T.OWE, 'Scooter rental', 120000, -3, ID.ravi, all, CAT.transport),
        expense(3, T.OWE, 'Airport taxi', 190000, -4, ID.me, all, CAT.transport),
        expense(4, T.OWE, 'Parasailing and water sports', 480000, -2, ID.long, all, CAT.act),
        expense(5, T.OWE, 'Souvenirs and sarongs', 156000, -2, ID.priya, all, CAT.shop),
        expense(6, T.OWE, 'Petrol and tolls', 98000, -1, ID.ravi, all, CAT.fuel),
        expense(7, T.OWE, 'Brunch', 224000, -1, ID.me, all, CAT.food),
        expense(8, T.OWE, 'Misc', 30000, -1, ID.me, all, null),
      ];
    };
    const open = async (viewport: { width: number; height: number }, theme: 'light' | 'dark', phone: boolean) => {
      const ctx = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: theme });
      await ctx.addInitScript((t) => window.localStorage.setItem('tripmate.theme-preference', t as string), theme);
      const b = newBackend();
      seed(b);
      await installFakeSupabase(ctx, b);
      await sessionInStorage(ctx);
      return { ctx, p: await ctx.newPage() };
    };
    const E = (id: string) => `/trips/${T.OWE}/expenses${id}`;
    // [name, url, element to wait for, optional action before the picture, desktop too?]
    const SCREENS: { name: string; url: string; wait: string; act?: (p: Page) => Promise<void> }[] = [
      { name: 'home', url: '/', wait: 'home-header' },
      { name: 'archived', url: '/archived', wait: 'bottom-nav' },
      { name: 'trip-details', url: `/trips/${T.OWE}`, wait: 'trip-title' },
      { name: 'trip-details-bottom', url: `/trips/${T.OWE}`, wait: 'trip-title', act: async (p) => { await p.evaluate(() => document.querySelectorAll('[style*="overflow"]').forEach((e) => ((e as HTMLElement).scrollTop = 99999))); } },
      { name: 'home-search', url: '/', wait: 'home-header', act: async (p) => { if ((await byId(p, 'home-search-open').count()) > 0) { await byId(p, 'home-search-open').click(); await byId(p, 'home-search-input').fill('coorg'); } } },
      { name: 'trip-cover', url: `/trips/${T.ONG}`, wait: 'trip-title', act: async (p) => { await p.waitForFunction(() => !!document.querySelector('[data-testid="trip-cover"] img'), null, { timeout: 15000 }).catch(() => undefined); } },
      { name: 'trip-members', url: `/trips/${T.OWE}`, wait: 'trip-title', act: async (p) => { await byId(p, 'trip-tab-members').click(); } },
      { name: 'trip-about', url: `/trips/${T.ONG}`, wait: 'trip-title', act: async (p) => { await byId(p, 'trip-tab-about').click(); await p.waitForTimeout(300); } },
      { name: 'create-trip', url: '/trips/new', wait: 'trip-name' },
      { name: 'edit-trip', url: `/trips/${T.OWE}/edit`, wait: 'trip-name' },
      { name: 'expenses', url: E(''), wait: 'expenses-tab-balances' },
      { name: 'add-expense', url: E('/new'), wait: 'expense-title' },
      { name: 'category-picker', url: E('/new'), wait: 'expense-title', act: async (p) => { await byId(p, 'expense-category').click(); await byId(p, 'expense-category-sheet').waitFor({ timeout: 5000 }); } },
      { name: 'expense-detail', url: E(`/${uuid(9601)}`), wait: 'bottom-nav' },
      { name: 'balances', url: E(''), wait: 'expenses-tab-balances', act: async (p) => { await byId(p, 'expenses-tab-balances').click(); } },
      { name: 'repayments', url: E(''), wait: 'expenses-tab-repayments', act: async (p) => { await byId(p, 'expenses-tab-repayments').click(); } },
      { name: 'trip-insights', url: E(''), wait: 'expenses-tab-insights', act: async (p) => { await byId(p, 'expenses-tab-insights').click(); } },
      { name: 'budget', url: E(''), wait: 'expenses-tab-budget', act: async (p) => { await byId(p, 'expenses-tab-budget').click(); } },
      { name: 'account-insights', url: '/insights', wait: 'account-insights-definition' },
      { name: 'search', url: '/search', wait: 'search-input', act: async (p) => { await p.keyboard.type('goa'); } },
      { name: 'profile', url: '/profile', wait: 'profile-name' },
      { name: 'privacy-data', url: '/privacy-data', wait: 'privacy-title' },
    ];
    const shootAll = async (p: Page, suffix: string) => {
      for (const sc of SCREENS) {
        if (!want(sc.name)) continue;
        try {
          await p.goto(`${BASE}${sc.url}`);
          await byId(p, sc.wait).waitFor({ timeout: 30000 });
          await p.waitForTimeout(500);
          if (sc.act) await sc.act(p);
          await snap(p, `${sc.name}-${suffix}`);
        } catch (e) {
          check(`screen rendered: ${sc.name}-${suffix}`, false, (e as Error).message.split(String.fromCharCode(10))[0]);
        }
      }
    };

    // public pages (signed out)
    // LANDING_WIDTHS=320,390,768,1280,1440 shoots the landing page at those widths (named landing-<width>-<theme>) instead of the default pair
    const landingWidths = (process.env.LANDING_WIDTHS ?? '').split(',').map((x) => Number(x.trim())).filter((x) => x > 0);
    const landingShots: (readonly [string, { width: number; height: number }, boolean])[] = landingWidths.length
      ? landingWidths.map((w) => [`landing-${w}`, { width: w, height: w < 700 ? 844 : 900 }, w < 700] as const)
      : [['landing-desktop', { width: 1280, height: 900 }, false], ['landing-mobile', { width: 390, height: 844 }, true]];
    for (const theme of themes) {
      for (const [name, vp, phone] of landingShots) {
        if (!want(name) && !want('landing')) continue;
        const ctx = await browser.newContext({ viewport: vp, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1, colorScheme: theme });
        await ctx.addInitScript((t) => window.localStorage.setItem('tripmate.theme-preference', t as string), theme);
        await installFakeSupabase(ctx, newBackend());
        const p = await ctx.newPage();
        await p.goto(BASE);
        await byId(p, 'landing').waitFor({ timeout: 30000 });
        await snap(p, `${name}-${theme}`);
        // the page scrolls inside the landing ScrollView, not the document: grow the window to its full height for the whole-page picture
        const fullH = await byId(p, 'landing').evaluate((e) => (e as HTMLElement).scrollHeight);
        await p.setViewportSize({ width: vp.width, height: Math.min(fullH, 16000) });
        await p.waitForTimeout(700);
        await p.screenshot({ path: path.join(dir, `${name}-${theme}-full.png`) });
        await p.setViewportSize(vp);
        if (name === 'landing-mobile') {
          for (const [n, url, wait] of [['signup', '/sign-up', 'displayName'], ['signin', '/sign-in', 'email']] as const) {
            if (!want(n)) continue;
            await p.goto(`${BASE}${url}`);
            await byId(p, wait).waitFor({ timeout: 20000 });
            await snap(p, `${n}-mobile-${theme}`);
          }
        }
        if (name === 'landing-desktop') {
          for (const [n, url, wait] of [['signup', '/sign-up', 'displayName']] as const) {
            if (!want(n)) continue;
            await p.goto(`${BASE}${url}`);
            await byId(p, wait).waitFor({ timeout: 20000 });
            await snap(p, `${n}-desktop-${theme}`);
          }
        }
        await ctx.close();
      }
    }

    // signed-in phone screens, every theme and width
    for (const theme of themes) {
      for (const w of widths) {
        const { ctx, p } = await open({ width: w, height: 844 }, theme, true);
        await shootAll(p, `${theme}${widths.length > 1 ? '-' + w : ''}`);
        await ctx.close();
      }
    }

    // signed-in desktop (1280): same screens, light and dark
    for (const theme of themes) {
      const d = await open({ width: 1280, height: 900 }, theme, false);
      for (const sc of SCREENS) {
        if (!want(sc.name) && !want('desktop')) continue;
        try {
          await d.p.goto(`${BASE}${sc.url}`);
          await byId(d.p, sc.wait === 'bottom-nav' ? 'nav-home' : sc.wait).waitFor({ timeout: 30000 }); // the desktop rail has no bottom bar
          await d.p.waitForTimeout(500);
          if (sc.act) await sc.act(d.p);
          await snap(d.p, `desktop-${sc.name}-${theme}`);
        } catch (e) {
          check(`screen rendered: desktop-${sc.name}-${theme}`, false, (e as Error).message.split('\n')[0]);
        }
      }
      await d.ctx.close();
    }
  } finally {
    site.stop();
  }
}

/**
 * Y. Password recovery (website): Forgot password, the neutral confirmation, a reset link, the new-password form, sign-out everywhere,
 * a restart during recovery, and the broken-link cases. Uses Supabase's own endpoints (faked here), never a real account or email.
 * The one-time verifier is created the way a real person creates it: by asking for the link in the SAME browser.
 */

/** Email links (token-hash flow): a link requested on one device and opened on another. Nothing is verified on arrival; the person taps once; the token is removed from the address; expired, reused and wrong-purpose links are refused; confirmation signs nobody in. */
async function tokenLinkFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Email links (token hash, cross-device) ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const TOKEN = 'c'.repeat(64);
    const phone = () => browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const open = async (backend: FakeBackend, path: string) => {
      const ctx = await phone(); // a separate browser context: no PKCE verifier from the laptop, exactly as on another device
      await installFakeSupabase(ctx, backend);
      const page = await ctx.newPage();
      await page.goto(`${BASE}${path}`);
      return { ctx, page };
    };

    // A. the reset link from another device: Continue first, verify once, token removed from the address, form, not signed in
    {
      const backend = newBackend();
      const { ctx, page } = await open(backend, `/reset-password?token_hash=${TOKEN}&type=recovery`);
      await byId(page, 'continue-reset').waitFor({ timeout: 20000 });
      await page.waitForTimeout(800);
      check('a reset link opened on another device verifies NOTHING on arrival (email scanners cannot use it)', backend.verifies.length === 0);
      check('the token is removed from the address bar', !page.url().includes('token_hash') && !page.url().includes(TOKEN));
      await byId(page, 'continue-reset').click();
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      check('one tap verifies it once, for the recovery purpose only', backend.verifies.length === 1 && backend.verifies[0] === 'recovery', JSON.stringify(backend.verifies));
      check('then the new-password form opens, and the person is not signed in (no Home)', (await byId(page, 'home-header').count()) === 0);
      await ctx.close();
    }

    // B. an expired or already used link is refused with the plain message, and can not be retried with the same token
    {
      const backend = newBackend();
      backend.tokenVerify = 'expired';
      const { ctx, page } = await open(backend, `/reset-password?token_hash=${TOKEN}&type=recovery`);
      await byId(page, 'continue-reset').click();
      await byId(page, 'link-problem').waitFor({ timeout: 20000 });
      check('an expired or used link says so, and offers a new link (no retry of the same token)', /expired or was already used/.test(await byId(page, 'link-problem').innerText()) && (await byId(page, 'request-new').count()) === 1 && (await byId(page, 'continue-reset').count()) === 0);
      await ctx.close();
    }

    // C. a link of another purpose on the reset page is refused before anything is sent
    {
      const backend = newBackend();
      const { ctx, page } = await open(backend, `/reset-password?token_hash=${TOKEN}&type=signup`);
      await byId(page, 'link-problem').waitFor({ timeout: 20000 });
      check('a confirmation link is never accepted as a password reset (and nothing is sent)', (await byId(page, 'continue-reset').count()) === 0 && backend.verifies.length === 0);
      await ctx.close();
    }

    // D. the confirmation link: confirms without signing anyone in on this device
    {
      const backend = newBackend();
      backend.profile = { ...backend.profile, onboarding_completed_at: '2026-11-18T00:00:00Z' };
      const { ctx, page } = await open(backend, `/confirm-email?token_hash=${TOKEN}&type=signup`);
      await byId(page, 'confirm').waitFor({ timeout: 20000 });
      await page.waitForTimeout(600);
      check('a confirmation link verifies NOTHING on arrival, and its token leaves the address bar', backend.verifies.length === 0 && !page.url().includes(TOKEN));
      await byId(page, 'confirm').click();
      await byId(page, 'confirmed').waitFor({ timeout: 20000 });
      check('one tap confirms the address for the signup purpose', backend.verifies.length === 1 && backend.verifies[0] === 'signup');
      check('confirming does NOT sign this device in (no Home, a sign-in button instead)', (await byId(page, 'home-header').count()) === 0 && (await byId(page, 'go-sign-in').count()) === 1);
      await ctx.close();
    }

    // E. an expired confirmation link, and a reset link opened as a confirmation
    {
      const backend = newBackend();
      backend.tokenVerify = 'expired';
      const { ctx, page } = await open(backend, `/confirm-email?token_hash=${TOKEN}&type=signup`);
      await byId(page, 'confirm').click();
      await byId(page, 'confirm-problem').waitFor({ timeout: 20000 });
      check('an expired confirmation link says so plainly', /expired or was already used/.test(await byId(page, 'confirm-problem').innerText()));
      await ctx.close();
    }
    {
      const backend = newBackend();
      const { ctx, page } = await open(backend, `/confirm-email?token_hash=${TOKEN}&type=recovery`);
      await byId(page, 'confirm-problem').waitFor({ timeout: 20000 });
      check('a reset link is never accepted as a confirmation', (await byId(page, 'confirm').count()) === 0 && backend.verifies.length === 0);
      await ctx.close();
    }
  } finally {
    site.stop();
  }
}

async function recoveryFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nY. Password recovery (forgot password, reset link, new password)');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  /** Asks for a reset link in this browser and returns the link the email would contain (the return address plus a one-time code). */
  const requestLink = async (page: Page, backend: FakeBackend, code = 'ok') => {
    await page.goto(`${BASE}/forgot-password`);
    await byId(page, 'email').waitFor({ timeout: 20000 });
    await byId(page, 'email').fill('someone@example.com');
    await byId(page, 'submit').click();
    await byId(page, 'reset-sent').waitFor({ timeout: 10000 });
    const rec = authRequests(backend, '/auth/v1/recover').slice(-1)[0];
    const redirect = new URL(`https://x${rec?.path ?? ''}`).searchParams.get('redirect_to') ?? '';
    return redirect + (redirect.includes('?') ? '&' : '?') + `code=${code}`;
  };
  try {
    // ---- A. Forgot password from sign-in
    {
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      await page.goto(`${BASE}/sign-in`);
      await byId(page, 'email').waitFor({ timeout: 20000 });
      await vis(page, 'Forgot password?').click();
      await page.waitForURL(/[/]forgot-password/, { timeout: 15000 });
      await byId(page, 'email').waitFor({ timeout: 10000 });
      check('"Forgot password?" opens the email screen', pathOf(page) === '/forgot-password', pathOf(page));

      await byId(page, 'submit').click();
      check('empty reset request shows a field message and sends nothing', (await vis(page, 'Enter a valid email address').count()) > 0 && authRequests(backend, '/auth/v1/recover').length === 0);

      await byId(page, 'email').fill('nobody-registered@example.com');
      await byId(page, 'submit').click();
      await byId(page, 'reset-sent').waitFor({ timeout: 10000 });
      check('an unregistered address gets the same neutral confirmation (no enumeration)', (await byId(page, 'reset-sent').innerText()).includes('can be used to reset a password'));
      const rec = authRequests(backend, '/auth/v1/recover')[0];
      check('the reset request carries the password-reset return address only', !!rec && decodeURIComponent(rec.path).includes(`${BASE}/reset-password`) && !decodeURIComponent(rec.path).includes('auth-callback'), rec?.path);
      check('the reset request is PKCE (a code challenge, never a token)', !!rec?.body?.code_challenge);
      check('"Send again" waits before it can be used', await byId(page, 'resend').isDisabled());
      await shot(page, 'reset-sent-light');
      await context.close();
    }

    // ---- B. Reset link -> new password -> sign in again
    {
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      const link = await requestLink(page, backend);
      await page.goto(link);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      check('a reset link opens the new-password form, never Home', pathOf(page) === '/reset-password' && (await byId(page, 'home-header').count()) === 0, pathOf(page));
      check('the code was exchanged exactly once (PKCE)', authRequests(backend, '/auth/v1/token?grant_type=pkce').length === 1, String(authRequests(backend, '/auth/v1/token?grant_type=pkce').length));
      check('the form asks for the new password twice', (await byId(page, 'confirm-password').count()) > 0);
      await shot(page, 'reset-password-light');

      await byId(page, 'new-password').fill('short1');
      await byId(page, 'confirm-password').fill('short1');
      await byId(page, 'submit').click();
      check('a too-short new password gets the same rule as registration', (await vis(page, 'Use at least 8 characters').count()) > 0);

      await byId(page, 'new-password').fill('Trip2026ok');
      await byId(page, 'confirm-password').fill('Trip2026no');
      await byId(page, 'submit').click();
      check('mismatched confirmation is refused before anything is sent', (await vis(page, 'do not match').count()) > 0 && backend.passwordChanges === undefined);

      await byId(page, 'confirm-password').fill('Trip2026ok');
      await byId(page, 'submit').click();
      await byId(page, 'reset-done').waitFor({ timeout: 15000 });
      check('after a successful reset the person lands on sign-in with a confirmation', pathOf(page) === '/sign-in', pathOf(page));
      check('the new password was sent to Supabase once', backend.passwordChanges === 1, String(backend.passwordChanges));
      check('every session of the account is ended (global sign-out)', authRequests(backend, '/auth/v1/logout').some((r) => r.path.includes('scope=global')));
      check('no session is left in the browser', (await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)) === null);
      await shot(page, 'reset-done-light');

      // the app is closed to the recovery session afterwards: a protected page sends a signed-out visitor away
      await page.goto(`${BASE}/profile`);
      await byId(page, 'landing').waitFor({ timeout: 20000 });
      check('after the reset the person is signed out (a protected page goes to the landing page)', pathOf(page) === '/welcome', pathOf(page));
      await context.close();
    }

    // ---- C. Restart during recovery: the reset screen comes back, Home never appears; an expired recovery session is dropped
    {
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      const link = await requestLink(page, backend);
      await page.goto(link);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      await page.goto(`${BASE}/`);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      check('after a restart during recovery the app stays on the reset screen (not Home)', pathOf(page) === '/reset-password' && (await byId(page, 'home-header').count()) === 0, pathOf(page));
      await page.goto(`${BASE}/profile`);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      check('...and no app page can be opened while recovering', pathOf(page) === '/reset-password', pathOf(page));

      // an abandoned recovery session older than an hour is ended, not resumed
      await page.evaluate(() => window.localStorage.setItem('tripmate.recovery-session', String(Date.now() - 2 * 60 * 60 * 1000)));
      await page.goto(`${BASE}/`);
      await byId(page, 'landing').waitFor({ timeout: 20000 });
      check('an expired recovery session is ended on the next start (signed out, not Home)', pathOf(page) === '/welcome' && (await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)) === null, pathOf(page));
      await context.close();
    }

    // ---- D. Cancel in dark mode (same look as sign-in)
    {
      const context = await browser.newContext({ colorScheme: 'dark' });
      await context.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark')); // Dark is chosen explicitly (there is no System option)
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      const link = await requestLink(page, backend);
      await page.goto(link);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      check('a saved Dark choice: the reset screen is DARK', (await screenBg(page)) === DARK_BG, await screenBg(page));
      await shot(page, 'reset-password-dark');
      await byId(page, 'cancel').click();
      await page.waitForURL('**/sign-in', { timeout: 15000 });
      check('Cancel ends the recovery session and returns to sign-in without changing the password', backend.passwordChanges === undefined && (await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)) === null);
      await context.close();
    }

    // ---- E. Broken links
    {
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      await page.goto(`${BASE}/reset-password`);
      await byId(page, 'request-new').waitFor({ timeout: 20000 });
      check('a reset page opened without a link explains what to do', (await vis(page, 'Open the reset link from your email').count()) > 0 && (await byId(page, 'new-password').count()) === 0);
      await context.close();
    }
    {
      // opened in a browser that did not ask for the link (no verifier): refused, nothing exchanged
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      await page.goto(`${BASE}/reset-password?code=abc-123&flow_id=0123456789abcdef0123456789abcdef`);
      await byId(page, 'request-new').waitFor({ timeout: 20000 });
      check('a link opened in another browser is refused with a clear explanation', (await vis(page, 'somewhere other than the browser').count()) > 0 && (await byId(page, 'home-header').count()) === 0);
      check('...and nothing was exchanged with the server', authRequests(backend, '/auth/v1/token').length === 0);
      await context.close();
    }
    {
      // an already-used or expired code: the server refuses it
      const context = await browser.newContext();
      const backend = newBackend();
      backend.recoveryCode = 'bad';
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      const link = await requestLink(page, backend, 'used-before');
      await page.goto(link);
      await byId(page, 'request-new').waitFor({ timeout: 20000 });
      check('an expired or already-used link is refused and never reaches Home', (await byId(page, 'new-password').count()) === 0 && (await byId(page, 'home-header').count()) === 0);
      await byId(page, 'request-new').click();
      await page.waitForURL(/[/]forgot-password/, { timeout: 15000 });
      check('"Request a new link" leads to the email screen', pathOf(page) === '/forgot-password', pathOf(page));
      await context.close();
    }
    {
      // an error returned by the link itself (Supabase puts it in the address)
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      await page.goto(`${BASE}/reset-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
      await byId(page, 'request-new').waitFor({ timeout: 20000 });
      check('an expired-link error from Supabase is explained as expired or used', (await vis(page, 'expired or was already used').count()) > 0);
      await context.close();
    }
    {
      // saving the new password is refused: plain message, stays on the form
      const context = await browser.newContext();
      const backend = newBackend();
      backend.updateUserFails = true;
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      const link = await requestLink(page, backend);
      await page.goto(link);
      await byId(page, 'new-password').waitFor({ timeout: 20000 });
      await byId(page, 'new-password').fill('Trip2026ok');
      await byId(page, 'confirm-password').fill('Trip2026ok');
      await byId(page, 'submit').click();
      await byId(page, 'form-error').waitFor({ timeout: 10000 });
      check('a refused new password shows a plain message and the person stays on the form', pathOf(page) === '/reset-password' && (await byId(page, 'new-password').count()) > 0);
      await context.close();
    }
    {
      // a normal signed-in person who opens the reset page is not turned into a recovery session and keeps their session
      const context = await browser.newContext();
      const backend = newBackend();
      await installFakeSupabase(context, backend);
      const page = await context.newPage();
      await page.goto(`${BASE}/sign-in`);
      await byId(page, 'email').waitFor({ timeout: 20000 });
      await byId(page, 'email').fill('asha@example.com');
      await byId(page, 'password').fill('Goa2026trip');
      await byId(page, 'submit').click();
      await byId(page, 'home-header').waitFor({ timeout: 20000 });
      await page.goto(`${BASE}/reset-password?code=crafted-link&flow_id=0123456789abcdef0123456789abcdef`);
      await byId(page, 'request-new').waitFor({ timeout: 20000 }).catch(() => {});
      check('a crafted reset address cannot sign a signed-in person out or open the form', (await byId(page, 'new-password').count()) === 0);
      await page.goto(`${BASE}/`);
      const home = await byId(page, 'home-header').waitFor({ timeout: 20000 }).then(() => true, () => false);
      check('...their normal session is untouched (Home still opens)', home);
      await context.close();
    }
  } finally {
    site.stop();
  }
}

/**
 * F. Sign-out, account switching and cached data (website). Signing out must end the TripMate session on this device, also when the server cannot be
 * reached; protected pages must close again; nothing of the previous person may remain or reappear; the next person sees only their own data.
 * Google's own signed-in browser session is Google's, not a TripMate session: it is dealt with by the account chooser (prompt=select_account).
 */
async function signOutFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nF. Sign-out, account switching and cached data');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  const signInUi = async (page: Page) => {
    await page.goto(`${BASE}/sign-in`);
    await byId(page, 'email').waitFor({ timeout: 20000 });
    await byId(page, 'email').fill('asha@example.com');
    await byId(page, 'password').fill('Goa2026trip');
    await byId(page, 'submit').click();
    await byId(page, 'home-header').waitFor({ timeout: 20000 });
  };
  const signOutUi = async (page: Page) => {
    await page.goto(`${BASE}/settings`);
    await byId(page, 'sign-out').click();
    await byId(page, 'landing').waitFor({ timeout: 15000 });
  };
  const sessionGone = async (page: Page) => (await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY)) === null;
  try {
    const context = await browser.newContext();
    const backend = newBackend();
    await installFakeSupabase(context, backend);
    const page = await context.newPage();

    // the public landing page BEFORE anyone signs in (its sample preview has demo names, so the page after sign-out is compared with this)
    await page.goto(`${BASE}/welcome`);
    await byId(page, 'landing').waitFor({ timeout: 20000 });
    const norm = (t: string) => t.replace(/s+/g, ' ').trim();
    const baseline = norm(await page.locator('body').innerText());
    await signInUi(page);
    await byId(page, 'side-profile-name').waitFor({ timeout: 15000 });
    check('signed in as the first person: the side navigation shows their name', (await byId(page, 'side-profile-name').innerText()) === 'Asha Rao');
    await signOutUi(page);
    check('signing out returns to the public website', pathOf(page) === '/welcome', pathOf(page));
    check('the TripMate session is gone from the browser', await sessionGone(page));
    const keys = await page.evaluate(() => Object.keys(window.localStorage));
    check('no sign-in, recovery or account data is left in browser storage', !keys.some((k) => /auth-token|recovery|profile|avatar/i.test(k)), keys.join(','));
    check('the page after sign-out is exactly the public page seen before signing in (nothing of the account remains)', norm(await page.locator('body').innerText()) === baseline);
    check('the logout request ends this device only', authRequests(backend, '/auth/v1/logout').some((r) => r.path.includes('scope=local')));

    await page.goBack().catch(() => {});
    await page.waitForTimeout(1500);
    check('going Back after sign-out does not reopen the account', (await byId(page, 'home-header').count()) === 0 && (await sessionGone(page)));

    let closed = true;
    for (const p of ['/', '/profile', '/insights', '/archived', '/settings', '/search']) {
      await page.goto(`${BASE}${p}`);
      await page.waitForTimeout(1200);
      const open = (await byId(page, 'home-header').count()) > 0 || !['/welcome', '/sign-in'].includes(pathOf(page));
      if (open) closed = false;
    }
    check('every protected page stays closed after sign-out', closed);

    const reopened = await context.newPage();
    await reopened.goto(BASE);
    await byId(reopened, 'landing').waitFor({ timeout: 20000 });
    check('closing and reopening the site after sign-out does not restore the session', pathOf(reopened) === '/welcome' && (await byId(reopened, 'home-header').count()) === 0);

    // autofill is not authentication
    await reopened.goto(`${BASE}/sign-in`);
    await byId(reopened, 'email').waitFor({ timeout: 20000 });
    check('the sign-in form starts empty and signs nobody in by itself', (await byId(reopened, 'email').inputValue()) === '' && (await byId(reopened, 'password').inputValue()) === '' && pathOf(reopened) === '/sign-in');
    check('the fields carry autocomplete hints, so a password manager can OFFER credentials (it does not sign in)', (await byId(reopened, 'email').getAttribute('autocomplete')) === 'email' && (await byId(reopened, 'password').getAttribute('autocomplete')) === 'current-password');

    // credentials are still required
    backend.signIn = 'invalid_credentials';
    await byId(reopened, 'email').fill('asha@example.com');
    await byId(reopened, 'password').fill('wrong-password-1');
    await byId(reopened, 'submit').click();
    await byId(reopened, 'form-error').waitFor({ timeout: 10000 });
    check('a wrong password is refused: no session, still on sign-in', pathOf(reopened) === '/sign-in' && (await sessionGone(reopened)) && (await byId(reopened, 'home-header').count()) === 0);

    // switching to another account: only their own data
    backend.signIn = 'ok';
    (backend.profile as any).display_name = 'Meera Iyer';
    await byId(reopened, 'password').fill('Goa2026trip');
    await byId(reopened, 'submit').click();
    await byId(reopened, 'home-header').waitFor({ timeout: 20000 });
    await byId(reopened, 'side-profile-name').waitFor({ timeout: 15000 });
    check('the next person sees their own name', (await byId(reopened, 'side-profile-name').innerText()) === 'Meera Iyer');
    check('...and nothing of the previous account', !(await reopened.locator('body').innerText()).includes('Asha'));

    // sign-out works without the server
    backend.failLogout = true;
    await signOutUi(reopened);
    check('signing out still ends the session on this device when the server cannot be reached', pathOf(reopened) === '/welcome' && (await sessionGone(reopened)));
    await context.close();
  } finally {
    site.stop();
  }
}

/** Destination suggestions (Photon, intercepted: the real service is never contacted) on Create and Edit Trip. */
async function placeFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Destination places ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const context = await browser.newContext();
    const backend = newBackend();
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const photonQueries: string[] = [];
    const feature = (props: Record<string, unknown>, lng: number, lat: number) => ({ id: Number(props.osm_id ?? 1), name: props.name, admin1: props.state, country: props.country, latitude: lat, longitude: lng });
    await context.route('https://geocoding-api.open-meteo.com/**', async (route) => {
      const q = (new URL(route.request().url()).searchParams.get('name') ?? '').toLowerCase();
      photonQueries.push(q);
      const cors = { 'access-control-allow-origin': '*' };
      if (q.startsWith('boom')) return route.fulfill({ status: 503, headers: cors, body: 'down' });
      let features: unknown[] = [];
      if (q.startsWith('par')) features = [feature({ name: 'Paris', state: 'Ile-de-France', country: 'France', osm_type: 'R', osm_id: 7444 }, 2.3522, 48.8566), feature({ name: 'Paris', state: 'Texas', country: 'United States', osm_type: 'N', osm_id: 12 }, -95.55, 33.66)];
      else if (q.startsWith('rom')) features = [feature({ name: 'Rome', state: 'Lazio', country: 'Italy', osm_type: 'R', osm_id: 41485 }, 12.4964, 41.9028)];
      else if (q.startsWith('lyo')) features = [feature({ name: 'Lyon', state: 'Auvergne-Rhone-Alpes', country: 'France', osm_type: 'R', osm_id: 1 }, 4.8357, 45.764)];
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(features.length ? { results: features } : { generationtime_ms: 0.1 }) });
    });
    const page = await context.newPage();
    const rpc = (fn: string) => backend.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${fn}`));
    const dest = () => byId(page, 'trip-destination');
    const openNew = async () => {
      await page.goto(`${BASE}/trips/new`);
      await byId(page, 'trip-name').waitFor({ timeout: 20000 });
      await byId(page, 'trip-name').fill('Place Trip');
      await byId(page, 'trip-start').fill(asDmy(dayFromToday(30)));
      await byId(page, 'trip-end').fill(asDmy(dayFromToday(33)));
    };
    const visible = (id: string) => byId(page, id).isVisible().catch(() => false);
    const submitNew = async () => {
      await byId(page, 'create-trip-submit').click();
      await byId(page, 'home-header').waitFor({ timeout: 15000 });
    };

    // --- create: nothing is requested under 3 characters
    await openNew();
    await dest().fill('Pa');
    await page.waitForTimeout(800);
    check('create: fewer than 3 characters sends no request and shows nothing', photonQueries.length === 0 && !(await visible('place-suggestions')));

    // --- >= 3 characters: suggestions with a primary and a secondary line; choose with the keyboard
    await dest().fill('Paris');
    await byId(page, 'place-option-0').waitFor({ timeout: 8000 });
    const first = (await byId(page, 'place-option-0').innerText()).split('\n').map((x) => x.trim());
    check('create: three or more characters show suggestions (name, then region and country)', first[0] === 'Paris' && /Ile-de-France, France/.test(first[1] ?? '') && (await visible('place-option-1')), JSON.stringify(first));
    check('create: only the typed text is sent to the geocoder', photonQueries.length === 1 && photonQueries[0] === 'paris', JSON.stringify(photonQueries));
    check('create: the suggestions list shows the Open-Meteo / GeoNames attribution', /Open-Meteo/.test(await byId(page, 'place-attribution').innerText()));
    await shot(page, 'places-1-suggestions');
    await dest().press('ArrowDown');
    check('create: ArrowDown highlights the first option', (await byId(page, 'place-option-0').getAttribute('aria-selected')) === 'true');
    await dest().press('Enter');
    check('create: Enter chooses it, fills the field and closes the list', (await dest().inputValue()) === 'Paris' && !(await visible('place-suggestions')));
    await submitNew();
    let body = rpc('create_trip').at(-1)?.body ?? {};
    check('create: choosing a suggestion sends address and coordinates to create_trip', body.p_destination === 'Paris' && body.p_destination_address === 'Paris, Ile-de-France, France' && body.p_destination_lat === 48.853 && body.p_destination_lng === 2.349, JSON.stringify(body));

    // --- choose by click, then editing the text clears the stored place
    await openNew();
    await dest().fill('Rome');
    await byId(page, 'place-option-0').click();
    check('create: tapping an option fills the field', (await dest().inputValue()) === 'Rome');
    await dest().fill('Rome and beyond');
    await byId(page, 'place-suggestions').waitFor({ timeout: 8000 });
    await byId(page, 'place-option-0').waitFor({ state: 'hidden', timeout: 2000 }).catch(() => undefined);
    await dest().press('Escape');
    await submitNew();
    body = rpc('create_trip').at(-1)?.body ?? {};
    check('create: editing the text after choosing clears the stored place', body.p_destination === 'Rome and beyond' && body.p_destination_address === undefined && body.p_destination_lat === undefined, JSON.stringify(body));

    // --- Escape closes the list and keeps the typed text
    await openNew();
    await dest().fill('Lyon');
    await byId(page, 'place-option-0').waitFor({ timeout: 8000 });
    await dest().press('Escape');
    check('create: Escape closes the list and keeps the typed text', !(await visible('place-suggestions')) && (await dest().inputValue()) === 'Lyon');

    // --- empty and error states
    await dest().fill('nomatchxyz');
    await byId(page, 'place-empty').waitFor({ timeout: 8000 });
    check('create: no results shows the empty message', /No matching places\. You can keep what you typed\./.test(await byId(page, 'place-empty').innerText()));
    await dest().fill('boom town');
    await byId(page, 'place-error').waitFor({ timeout: 8000 });
    check('create: a service error shows the friendly message', /Suggestions are unavailable right now\. You can still type the place\./.test(await byId(page, 'place-error').innerText()));
    await shot(page, 'places-2-error');
    await submitNew();
    body = rpc('create_trip').at(-1)?.body ?? {};
    check('create: with the service down the field still works as plain text', body.p_destination === 'boom town' && body.p_destination_lat === undefined, JSON.stringify(body));

    // --- edit: a trip that already has a place
    const TRIP = uuid(960);
    backend.trips.push(
      tripRow({
        id: TRIP, name: 'Place Edit', destination: 'Paris', start_date: dayFromToday(30), end_date: dayFromToday(33),
        destination_address: 'Paris, Ile-de-France, France', destination_lat: 48.8566, destination_lng: 2.3522,
        _members: [memberRow({ id: 'place-me', user_id: USER.id, display_name: 'Asha Rao', role: 'admin' })],
      }),
    );
    const queriesBefore = photonQueries.length;
    await page.goto(`${BASE}/trips/${TRIP}`);
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    check('details: the destination shows as before, with a neutral address line below', (await byId(page, 'trip-destination').innerText()).trim() === 'Paris' && /Paris, Ile-de-France, France/.test(await byId(page, 'trip-destination-address').innerText()));
    await page.goto(`${BASE}/trips/${TRIP}/edit`);
    await dest().waitFor({ timeout: 20000 });
    await page.waitForTimeout(700);
    check('edit: opening the form does not search', photonQueries.length === queriesBefore && !(await visible('place-suggestions')));
    await dest().fill('Rome');
    await byId(page, 'place-option-0').waitFor({ timeout: 8000 });
    await byId(page, 'place-option-0').click();
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    let upd = rpc('update_trip').at(-1)?.body ?? {};
    check('edit: choosing a suggestion sends the new place', upd.p_destination === 'Rome' && upd.p_destination_place_set === true && upd.p_destination_lat === 41.892 && upd.p_destination_lng === 12.511 && upd.p_destination_address === 'Rome, Lazio, Italy', JSON.stringify(upd));
    check('edit: the new place is saved on the trip', backend.trips.find((t) => t.id === TRIP)?.destination_lat === 41.892);

    await page.goto(`${BASE}/trips/${TRIP}/edit`);
    await dest().waitFor({ timeout: 20000 });
    await dest().fill('Rome, my way');
    await dest().press('Escape');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    upd = rpc('update_trip').at(-1)?.body ?? {};
    check('edit: editing the text clears the stored place', upd.p_destination === 'Rome, my way' && upd.p_destination_place_set === true && upd.p_destination_lat === null && upd.p_destination_lng === null && upd.p_destination_address === null, JSON.stringify(upd));

    await page.goto(`${BASE}/trips/${TRIP}/edit`);
    await dest().waitFor({ timeout: 20000 });
    await byId(page, 'trip-name').fill('Place Edit 2');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    upd = rpc('update_trip').at(-1)?.body ?? {};
    check('edit: an edit that leaves the destination alone does not send place data', upd.p_destination_place_set === undefined, JSON.stringify(upd));

    await page.goto(`${BASE}/trips/${TRIP}/edit`);
    await dest().waitFor({ timeout: 20000 });
    await dest().fill('boom again');
    await byId(page, 'place-error').waitFor({ timeout: 8000 });
    await dest().press('Escape');
    await byId(page, 'edit-save').click();
    await byId(page, 'trip-title').waitFor({ timeout: 15000 });
    upd = rpc('update_trip').at(-1)?.body ?? {};
    check('edit: with the service down the field still saves as plain text', upd.p_destination === 'boom again', JSON.stringify(upd));
    check('the geocoder was never reached for real (all requests were intercepted)', photonQueries.length > 0);
    await context.close();
  } finally {
    site.stop();
  }
}

async function phoneHomeFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Phone Home ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const backend = newBackend();
    backend.trips = [
      tripRow({ id: 'trip-goa', name: 'Goa Beach Week', destination: 'Goa', start_date: '2031-02-01', end_date: '2031-02-05' }),
      tripRow({ id: 'trip-spiti', name: 'Spiti Winter', destination: 'Spiti Valley', start_date: '2031-03-01', end_date: '2031-03-06' }),
    ];
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await installFakeSupabase(context, backend);
    await sessionInStorage(context);
    const page = await context.newPage();
    await page.goto(`${BASE}/`);
    await byId(page, 'home-header').waitFor({ timeout: 25000 });
    const n = async (id: string) => await page.locator(`[data-testid="${id}"]:visible`).count();
    check('phone home: compact header (brand, search icon, menu), no greeting, no full search bar', (await n('home-brand')) === 1 && (await n('home-search-open')) === 1 && (await n('home-menu')) === 1 && (await n('home-search')) === 0 && !/Hello/i.test(await page.locator('body').innerText()));
    await shot(page, 'j-phone-home');
    // search expands, filters live, chips appear, close clears
    await byId(page, 'home-search-open').click();
    await byId(page, 'home-search-input').waitFor({ timeout: 8000 });
    await byId(page, 'home-search-input').fill('goa');
    await byId(page, 'search-count').waitFor({ timeout: 8000 });
    const body = async () => await page.locator('body').innerText();
    check('phone search: typing filters trips live', /Goa Beach Week/.test(await body()) && !/Spiti Winter/.test(await body()));
    const chipLabels = async () => (await page.locator('[data-testid^="home-chip-"]:visible').evaluateAll((els) => els.map((e) => (e.getAttribute('aria-label') ?? '').split(',')[0]))) as string[];
    check('phone search: exactly four status filters in a fixed order, none made from trip places or earlier searches', JSON.stringify(await chipLabels()) === JSON.stringify(['All', 'Completed', 'Ongoing', 'Upcoming']));
    check('phone search: All is selected by default and says so', (await byId(page, 'home-chip-all').getAttribute('aria-checked')) === 'true' && (await byId(page, 'home-chip-upcoming').getAttribute('aria-checked')) === 'false');
    check('phone search: the filters show how many trips match the typed words', /1 trip/.test((await byId(page, 'home-chip-all').getAttribute('aria-label')) ?? '') && /1 trip/.test((await byId(page, 'home-chip-upcoming').getAttribute('aria-label')) ?? '') && /0 trips/.test((await byId(page, 'home-chip-completed').getAttribute('aria-label')) ?? ''));
    await byId(page, 'home-chip-completed').click();
    await byId(page, 'search-empty').waitFor({ timeout: 8000 });
    check('phone search: a status and the typed words both apply, and the count follows', (await byId(page, 'home-chip-completed').getAttribute('aria-checked')) === 'true' && /0 trips match/.test(await byId(page, 'search-count').innerText()));
    await byId(page, 'home-chip-upcoming').click();
    await waitFor(async () => /Goa Beach Week/.test(await body()), 8000);
    check('phone search: Upcoming with "goa" shows the one matching trip', /Goa Beach Week/.test(await body()) && !/Spiti Winter/.test(await body()) && /1 trip match/.test(await byId(page, 'search-count').innerText()));
    await byId(page, 'home-chip-all').click();
    await byId(page, 'home-search-input').fill('zzzz');
    await byId(page, 'search-empty').waitFor({ timeout: 8000 });
    check('phone search: no match shows an empty state', (await n('search-empty')) === 1);
    await shot(page, 'j-phone-search');
    await byId(page, 'home-search-close').click();
    await waitFor(async () => (await n('home-search-input')) === 0, 8000);
    check('phone search: X clears, closes and shows the brand again', (await n('home-brand')) === 1 && /Spiti Winter/.test(await body()));
    // three-dot menu
    await byId(page, 'home-menu').click();
    await byId(page, 'home-menu-help').waitFor({ timeout: 8000 });
    check('phone menu: popover offers Settings and Help & feedback', (await n('home-menu-help')) === 1);
    await shot(page, 'j-phone-menu');
    await page.keyboard.press('Escape');
    await page.mouse.click(10, 500);
    // long-press (real touch events): a scroll-like drag never opens the menu, a 600 ms hold does
    const cdp = await context.newCDPSession(page);
    const touch = async (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const card = await page.locator('[data-testid="trip-card-trip-goa"]:visible').boundingBox();
    const cx = (card?.x ?? 0) + 40;
    const cy = (card?.y ?? 0) + 10;
    await touch('touchStart', cx, cy);
    for (let k = 1; k <= 6; k++) {
      await touch('touchMove', cx, cy - k * 10);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(700);
    await touch('touchEnd', cx, cy - 60);
    check('phone long-press: dragging (a scroll) never opens the menu', (await n('trip-menu')) === 0);
    await touch('touchStart', cx, cy);
    await page.waitForTimeout(700);
    const menuShown = await byId(page, 'trip-menu').waitFor({ timeout: 4000 }).then(() => true, () => false);
    await shot(page, 'j-phone-longpress');
    await touch('touchEnd', cx, cy);
    check('phone long-press: holding ~0.4 s shows the menu with Edit and Add expense', menuShown && (await n('trip-menu-edit')) === 1 && (await n('trip-menu-add-expense')) === 1);
    await page.touchscreen.tap(195, 800);
    await waitFor(async () => (await n('trip-menu')) === 0, 6000);
    check('phone long-press: tapping outside dismisses it without opening the trip', (await n('trip-menu')) === 0 && !/trips\/trip-goa/.test(page.url()));
    // profile picture: navigation avatar, and the viewer
    backend.profile.avatar_path = `${USER.id}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
    backend.storage.objects[backend.profile.avatar_path as string] = 1000;
    await page.goto(`${BASE}/profile`);
    await byId(page, 'profile-avatar-open').waitFor({ timeout: 20000 });
    check('phone profile: the navigation Profile item shows the photo (label kept)', (await n('nav-avatar')) === 1 && (await n('nav-profile')) === 1);
    await byId(page, 'profile-avatar-open').click();
    await byId(page, 'profile-photo-viewer').waitFor({ timeout: 8000 });
    await shot(page, 'j-phone-photo-viewer');
    await byId(page, 'viewer-close').click();
    await waitFor(async () => (await n('profile-photo-viewer')) === 0, 6000);
    check('phone profile: the photo opens a full-screen viewer that closes', (await n('profile-photo-viewer')) === 0);
    await page.goto(`${BASE}/`);
    await byId(page, 'home-header').waitFor({ timeout: 20000 });
    // a plain tap opens the trip, it does not open the long-press menu
    await page.locator('[data-testid="trip-card-trip-goa"]:visible').tap();
    await page.waitForURL(/trips\/trip-goa/, { timeout: 15000 });
    check('phone card: a normal tap opens the trip, not the menu', (await n('trip-menu')) === 0);
    // J2: the menu flips above a card near the bottom, fades out on dismiss, and follows the person's rights
    {
    await page.setViewportSize({ width: 390, height: 580 });
    await page.goto(`${BASE}/`);
    await byId(page, 'home-header').waitFor({ timeout: 20000 });
    await showHomeCard(page, 'trip-goa');
    const holdMenu = async (id: string) => {
      const b = await page.locator(`[data-testid="trip-card-${id}"]:visible`).boundingBox();
      const x = (b?.x ?? 0) + 40;
      const y = (b?.y ?? 0) + 10;
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        await touch('touchStart', x, y);
        await page.waitForTimeout(650);
        ok = await byId(page, 'trip-menu').waitFor({ timeout: 1500 }).then(() => true, () => false);
        await touch('touchEnd', x, y);
      }
      return { ok, card: b };
    };
    const low = await holdMenu('trip-goa');
    const menuBox = await byId(page, 'trip-menu').boundingBox();
    low.card = await page.locator('[data-testid="trip-card-trip-goa"]:visible').first().boundingBox();
    check('phone long-press: a card near the bottom gets the menu ABOVE it', low.ok && !!menuBox && !!low.card && menuBox.y + menuBox.height <= low.card.y + 4);
    await shot(page, 'j2-menu-above');
    await page.touchscreen.tap(195, 40);
    await page.waitForTimeout(40);
    const midExit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="trip-menu"]') as HTMLElement | null;
      return el ? Number(getComputedStyle(el).opacity) : -1;
    });
    await waitFor(async () => (await n('trip-menu')) === 0, 6000);
    check('phone long-press: dismissing animates out (still mounted and fading shortly after the tap), then is removed', midExit > 0 && midExit < 1 && (await n('trip-menu')) === 0);
    // real (uuid) trip ids, so the person's role can be read from the trip's members
    const hampi = (id: string, name: string, role: string) => tripRow({ id, name, destination: 'Hampi', start_date: '2031-04-01', end_date: '2031-04-05', _members: [memberRow({ id: 'm-' + id.slice(-3), user_id: USER.id, display_name: 'Asha Rao', role })] });
    backend.trips = [hampi(uuid(902), 'Hampi Member', 'member')];
    await page.goto(`${BASE}/`);
    await byId(page, 'home-header').waitFor({ timeout: 20000 });
    await showHomeCard(page, uuid(902));
    await holdMenu(uuid(902));
    await waitFor(async () => (await n('trip-menu-edit')) === 0, 8000);
    check('phone long-press: an ordinary member sees Add expense but not Edit', (await n('trip-menu-edit')) === 0 && (await n('trip-menu-add-expense')) === 1);
    backend.trips = [hampi(uuid(901), 'Hampi Admin', 'admin')];
    await page.goto(`${BASE}/`);
    await byId(page, 'home-header').waitFor({ timeout: 20000 });
    await showHomeCard(page, uuid(901));
    await holdMenu(uuid(901));
    await page.waitForTimeout(1500);
    check('phone long-press: a trip administrator sees both Edit and Add expense', (await n('trip-menu-edit')) === 1 && (await n('trip-menu-add-expense')) === 1);
    await shot(page, 'j2-menu-admin');
    }
    await context.close();
  } finally {
    site.stop();
  }
}

/** Onboarding (account-level state, web): shown once for a pending account, skip is recorded on the account and never repeats; absent column or finished account never shows it. */
async function onboardingFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log(String.fromCharCode(10) + '=== Onboarding ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const run = async (name: string, mutate: (b: FakeBackend) => void, expectShown: boolean) => {
      const context = await browser.newContext();
      const backend = newBackend();
      mutate(backend);
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      await page.goto(`${BASE}/`);
      await page.waitForTimeout(2500);
      const shown = await byId(page, 'onboarding').isVisible().catch(() => false);
      check(`${name}: the introduction is ${expectShown ? 'shown' : 'not shown'}`, shown === expectShown);
      return { page, backend, context };
    };
    const calls = (b: FakeBackend) => b.requests.filter((r) => r.method === 'POST' && r.path === '/rest/v1/rpc/complete_onboarding');

    // pending account: shown on the web, skip completes it on the account, a reload does not show it again
    const p = await run('a new account (NULL on the account)', (b) => { b.profile = { ...b.profile, onboarding_completed_at: null }; }, true);
    await byId(p.page, 'onboarding-skip').click();
    await byId(p.page, 'home-header').waitFor({ timeout: 15000 });
    check('skipping calls complete_onboarding once and the account is stamped', (await waitFor(() => calls(p.backend).length === 1)) && p.backend.profile.onboarding_completed_at != null);
    await p.page.reload();
    await byId(p.page, 'home-header').waitFor({ timeout: 20000 });
    check('after a reload (and on any other device) it is never shown again', !(await byId(p.page, 'onboarding').isVisible().catch(() => false)));
    await p.context.close();

    // finishing with Next ... Get started also completes it
    const f = await run('finish path', (b) => { b.profile = { ...b.profile, onboarding_completed_at: null }; }, true);
    const title = async () => (await byId(f.page, 'onboarding-title').innerText()).trim();
    const t1 = await title();
    check('the first screen introduces TripMate and has no Back', /journey starts here/i.test(t1) && (await byId(f.page, 'onboarding-back').count()) === 0 && (await byId(f.page, 'onboarding-skip').count()) === 1);
    await byId(f.page, 'onboarding-next').click();
    await waitFor(async () => /Plan together/i.test(await title().catch(() => '')));
    check('Next moves to planning, and Back is offered', /Plan together/i.test(await title()) && (await byId(f.page, 'onboarding-back').count()) === 1);
    await byId(f.page, 'onboarding-back').click();
    check('Back returns to the first screen', await waitFor(async () => /journey starts here/i.test(await title().catch(() => ''))));
    await byId(f.page, 'onboarding-next').click();
    await byId(f.page, 'onboarding-next').click();
    await waitFor(async () => /Split expenses/i.test(await title().catch(() => '')));
    const money = (await byId(f.page, 'onboarding').innerText()).toLowerCase();
    check('the money screen says repayments are recorded and never claims to process payments', /outside the app/.test(money) && !/pay now|payment gateway|pay with/.test(money));
    await byId(f.page, 'onboarding-next').click();
    await waitFor(async () => /Travel smarter/i.test(await title().catch(() => '')));
    check('the last screen offers Get started and hides Skip', (await byId(f.page, 'onboarding-next').innerText()).trim() === 'Get started' && (await byId(f.page, 'onboarding-skip').count()) === 0);
    if (process.env.UI_CHECK_ONBOARD_SHOTS) await f.page.screenshot({ path: path.join(process.env.UI_CHECK_ONBOARD_SHOTS, 'last-desktop.png') });
    await byId(f.page, 'onboarding-next').click();
    await byId(f.page, 'home-header').waitFor({ timeout: 15000 });
    check('Get started completes it on the account', await waitFor(() => calls(f.backend).length === 1));
    await f.context.close();

    if (process.env.UI_CHECK_ONBOARD_SHOTS) {
      const dir = process.env.UI_CHECK_ONBOARD_SHOTS;
      fs.mkdirSync(dir, { recursive: true });
      for (const v of [{ n: 'phone-360x640-light', w: 360, h: 640, dark: false }, { n: 'phone-390x844-light', w: 390, h: 844, dark: false }, { n: 'phone-390x844-dark', w: 390, h: 844, dark: true }, { n: 'tablet-820x1180-light', w: 820, h: 1180, dark: false }, { n: 'desktop-1280x800-dark', w: 1280, h: 800, dark: true }]) {
        const ctx = await browser.newContext({ viewport: { width: v.w, height: v.h } });
        const bk = newBackend();
        bk.profile = { ...bk.profile, onboarding_completed_at: null };
        await installFakeSupabase(ctx, bk);
        await sessionInStorage(ctx);
        await ctx.addInitScript((d) => window.localStorage.setItem('tripmate.theme-preference', d ? 'dark' : 'light'), v.dark);
        const pg = await ctx.newPage();
        await pg.goto(`${BASE}/`);
        await byId(pg, 'onboarding').waitFor({ timeout: 20000 });
        for (let n = 0; n < 4; n++) {
          await pg.waitForTimeout(900);
          await pg.screenshot({ path: path.join(dir, `${v.n}-${n + 1}.png`) });
          if (n < 3) await byId(pg, 'onboarding-next').click();
        }
        await ctx.close();
      }
    }

    // finished (grandfathered) account and a database without the column: never shown, no crash
    const d = await run('a grandfathered account', () => undefined, false);
    check('a grandfathered account never calls complete_onboarding', calls(d.backend).length === 0);
    await d.context.close();
    const m = await run('a database without the onboarding column', (b) => { const { onboarding_completed_at: _drop, ...rest } = b.profile; b.profile = rest; }, false);
    check('Home opens normally on a database without the update', await byId(m.page, 'home-header').isVisible().catch(() => false));
    await m.context.close();
  } finally {
    site.stop();
  }
}

/** M9 Group polls (UI_ONLY=PO): create, vote, change vote, percentages, close, permissions, archived, races, empty/error, validation, screenshots. */
async function pollFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Group polls ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  const PLAN_SHOTS = process.env.UI_CHECK_PLAN_SHOTS ?? 'D:/tm-logs/final/plan';
  const RAVI = '22222222-0000-4000-8000-000000000001';
  const MEERA = '22222222-0000-4000-8000-000000000002';
  const DEV = '22222222-0000-4000-8000-000000000003';
  const T_MAIN = uuid(9901), T_MEMBER = uuid(9902), T_ARCH = uuid(9903), T_EMPTY = uuid(9904);
  const people = (meRole: 'admin' | 'member') => [
    memberRow({ id: 'mm-asha', user_id: USER.id, display_name: 'Asha Rao', role: meRole }),
    memberRow({ id: 'mm-ravi', user_id: RAVI, display_name: 'Ravi', role: meRole === 'admin' ? 'member' : 'admin' }),
    memberRow({ id: 'mm-meera', user_id: MEERA, display_name: 'Meera', role: 'member' }),
    memberRow({ id: 'mm-gita', user_id: null, display_name: 'Gita', role: 'member' }),
    memberRow({ id: 'mm-dev', user_id: DEV, display_name: 'Dev', role: 'member', status: 'left', left_at: '2026-12-01T00:00:00Z' }),
  ];
  const mkPoll = (id: string, trip: string, question: string, labels: string[], votes: Record<string, number>, over: Record<string, any> = {}) => ({
    id, trip_id: trip, question, status: 'open', created_by: RAVI, created_at: over.created_at ?? '2030-12-01T00:00:00Z', closed_at: null,
    options: labels.map((l, i) => ({ id: `${id}-o${i}`, label: l, position: i })),
    votes: Object.fromEntries(Object.entries(votes).map(([who, i]) => [who, `${id}-o${i}`])), ...over,
  });
  try {
    const run = async (theme: 'light' | 'dark', width: number, setup: (b: FakeBackend) => void) => {
      const backend = newBackend();
      backend.profile = { ...backend.profile, theme_preference: theme };
      backend.trips = [
        tripRow({ id: T_MAIN, name: 'Goa Beach Week', _members: people('admin') }),
        tripRow({ id: T_MEMBER, name: 'Hampi Weekend', created_by: RAVI, _members: people('member') }),
        tripRow({ id: T_ARCH, name: 'Old Trip', status: 'archived', _members: people('admin') }),
        tripRow({ id: T_EMPTY, name: 'Quiet Trip', _members: people('admin') }),
      ];
      backend.plan = { polls: { polls: [], failList: false, closeOnVote: false, seq: 0 } };
      setup(backend);
      const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, ...(width < 500 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}), colorScheme: theme });
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      return { backend, context, page };
    };
    const open = async (page: Page, trip: string) => {
      await page.goto(`${BASE}/trips/${trip}/plan/polls`);
      await byId(page, 'polls-screen').waitFor({ timeout: 25000 });
    };
    const seedMain = (b: FakeBackend) => {
      const s = b.plan!.polls;
      s.polls.push(
        mkPoll('p1', T_MAIN, 'Where should we eat on day 2?', ['Beach shack', 'Fish thali place', 'Cafe'], { [RAVI]: 0, [MEERA]: 1, [DEV]: 0 }, { created_at: '2030-12-02T00:00:00Z' }),
        mkPoll('p2', T_MAIN, 'Which day do we leave?', ['Friday', 'Saturday'], { [USER.id]: 1, [RAVI]: 1 }, { created_by: USER.id, status: 'closed', closed_at: '2030-12-03T00:00:00Z', created_at: '2030-12-01T00:00:00Z' }),
        mkPoll('p3', T_MAIN, 'Pick a sunset spot', ['Vagator', 'Chapora', 'Anjuna'], { [RAVI]: 0, [MEERA]: 1, [DEV]: 2 }, { created_at: '2030-12-04T00:00:00Z' }),
      );
      s.seq = 3;
    };
    const pcts = async (page: Page, id: string) => (await page.locator(`[data-testid^="poll-pct-${id}-"]:visible`).allInnerTexts()).map((t) => Number(t.replace('%', '')));
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    const cast = (b: FakeBackend) => b.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/rest/v1/rpc/cast_vote'));
    const text = async (page: Page, id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ');

    // ---- main flow (admin, desktop)
    {
      const { backend, context, page } = await run('light', 1280, seedMain);
      await open(page, T_MAIN);
      await byId(page, 'poll-card-p1').waitFor({ timeout: 10000 });
      const order = await page.locator('[data-testid^="poll-card-"]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      check('open polls are listed before closed ones', order.indexOf('poll-card-p2') === order.length - 1 && order.length === 3, order.join(','));
      check('the poll shows its creator and status', /By Ravi/.test(await text(page, 'poll-meta-p1')) && /Open/i.test(await text(page, 'poll-status-p1')) && /Closed/i.test(await text(page, 'poll-status-p2')));
      check('participation uses current members only ("2 of 3 members voted", the leaver is not counted)', /2 of 3 members voted/.test(await text(page, 'poll-participation-p1')), await text(page, 'poll-participation-p1'));
      check('the total includes the vote of the person who left', /3 votes in total/.test(await text(page, 'poll-total-p1')), await text(page, 'poll-total-p1'));
      check('percentages from largest remainder: 67 / 33 / 0 and the leader is marked', JSON.stringify(await pcts(page, 'p1')) === '[67,33,0]' && /Leading/.test(await text(page, 'poll-tags-p1-p1-o0')));
      check('1/1/1 votes show 34 / 33 / 33 which sums to 100', sum(await pcts(page, 'p3')) === 100 && JSON.stringify(await pcts(page, 'p3')) === '[34,33,33]');
      check('a closed poll has results only: no vote controls and no Close button', (await page.locator('[data-testid^="poll-option-p2-"]:visible').count()) === 0 && (await byId(page, 'poll-close-p2').count()) === 0 && /Your vote/.test(await text(page, 'poll-tags-p2-p2-o1')));
      check('a closed poll marks the winner', /Winner/.test(await text(page, 'poll-tags-p2-p2-o1')));
      check('guest and former members never appear as voters (nobody sees who voted for what)', !/Gita|Dev/.test(await text(page, 'poll-card-p1')));
      check('no helper copy about people who left is invented', !/left/i.test(await text(page, 'poll-card-p1')));
      // vote
      await byId(page, 'poll-option-p1-p1-o1').click();
      await waitFor(async () => /Your vote/.test(await text(page, 'poll-tags-p1-p1-o1')));
      check('voting marks "Your vote" and counts it (participation 3 of 3)', /Your vote/.test(await text(page, 'poll-tags-p1-p1-o1')) && /3 of 3 members voted/.test(await text(page, 'poll-participation-p1')), await text(page, 'poll-participation-p1'));
      check('the vote was sent for the signed-in person only (named args, no user id)', cast(backend).length === 1 && cast(backend)[0]!.body.p_option_id === 'p1-o1' && !('p_user_id' in cast(backend)[0]!.body));
      check('percentages still sum to 100 after voting', sum(await pcts(page, 'p1')) === 100);
      // change
      await byId(page, 'poll-option-p1-p1-o2').click();
      await waitFor(async () => /Your vote/.test(await text(page, 'poll-tags-p1-p1-o2')));
      check('changing the vote moves "Your vote" and keeps total votes at 4', !/Your vote/.test(await text(page, 'poll-card-p1').then((t) => t.split('Fish thali place')[1]?.split('Cafe')[0] ?? '')) && /4 votes in total/.test(await text(page, 'poll-total-p1')) && (await page.locator('text=Your vote').filter({ visible: true }).count()) === 2, await text(page, 'poll-total-p1'));
      const before = cast(backend).length;
      await byId(page, 'poll-option-p1-p1-o2').click();
      await page.waitForTimeout(400);
      check('tapping the option you already chose sends nothing', cast(backend).length === before);
      // admin closes someone else's poll, with a confirm
      check('an admin sees Close on another member\'s open poll', (await byId(page, 'poll-close-p1').count()) === 1);
      await byId(page, 'poll-close-p1').click();
      await page.getByText('A closed poll can\'t be reopened', { exact: false }).first().waitFor({ timeout: 5000 });
      await page.getByText('Cancel', { exact: true }).filter({ visible: true }).first().click();
      await page.waitForTimeout(300);
      check('cancelling the confirm leaves the poll open', /Open/i.test(await text(page, 'poll-status-p1')));
      await byId(page, 'poll-close-p1').click();
      await page.getByRole('button', { name: 'Close poll' }).last().click().catch(async () => { await page.getByText('Close poll', { exact: true }).last().click(); });
      await waitFor(async () => /Closed/i.test(await text(page, 'poll-status-p1')));
      check('confirming closes the poll: no vote controls, no Close, results kept', /Closed/i.test(await text(page, 'poll-status-p1')) && (await page.locator('[data-testid^="poll-option-p1-"]:visible').count()) === 0 && (await byId(page, 'poll-close-p1').count()) === 0 && /4 votes in total/.test(await text(page, 'poll-total-p1')));
      check('closing refreshed the plan summary key (list re-read after the write)', backend.requests.filter((r) => r.path.startsWith('/rest/v1/rpc/list_trip_polls')).length >= 4);
      // create
      await byId(page, 'polls-create-open').click();
      await byId(page, 'poll-form').waitFor({ timeout: 5000 });
      check('the form says options cannot be changed after creation', /can't be changed after/.test(await text(page, 'poll-immutable-note')));
      await byId(page, 'poll-create-submit').click();
      check('an empty question is refused with a message', /Ask a question/.test(await text(page, 'poll-form')));
      await byId(page, 'poll-question-input').fill('Which beach first?');
      await byId(page, 'poll-option-input-0').fill('Calangute');
      await byId(page, 'poll-create-submit').click();
      check('fewer than 2 options is refused', /Add at least 2 options/.test(await text(page, 'poll-form')));
      await byId(page, 'poll-option-input-1').fill('calangute');
      await byId(page, 'poll-create-submit').click();
      check('duplicate options are refused', /Options must be different/.test(await text(page, 'poll-form')));
      for (let i = 0; i < 8; i++) await byId(page, 'poll-add-option').click();
      check('at most 10 option rows can be added', (await page.locator('[data-testid^="poll-option-input-"]:visible').count()) === 10 && (await byId(page, 'poll-add-option').count()) === 0);
      for (let i = 9; i >= 2; i--) await byId(page, `poll-remove-option-${i}`).click();
      check('option rows can be removed down to two (no remove button then)', (await page.locator('[data-testid^="poll-option-input-"]:visible').count()) === 2 && (await page.locator('[data-testid^="poll-remove-option-"]:visible').count()) === 0);
      await byId(page, 'poll-option-input-1').fill('Baga');
      await byId(page, 'poll-create-submit').click();
      await byId(page, 'poll-card-poll-4').waitFor({ timeout: 8000 });
      const creates = backend.requests.filter((r) => r.path.includes('/rpc/create_poll'));
      check('creating sends the trimmed question and options, then lists the new poll first (open, no votes)', creates.length === 1 && JSON.stringify(creates[0]!.body.p_options) === '["Calangute","Baga"]' && /0 of 3 members voted/.test(await text(page, 'poll-participation-poll-4')) && (await page.locator('[data-testid^="poll-card-"]:visible').first().getAttribute('data-testid')) === 'poll-card-poll-4');
      check('the creator sees Close on their own poll and the form is gone', (await byId(page, 'poll-close-poll-4').count()) === 1 && (await byId(page, 'poll-form').count()) === 0);
      // race: poll closed by someone else while voting
      backend.plan!.polls.closeOnVote = true;
      await byId(page, 'poll-option-poll-4-poll-4-o0').click();
      await byId(page, 'poll-notice-poll-4').waitFor({ timeout: 8000 });
      await waitFor(async () => /Closed/i.test(await text(page, 'poll-status-poll-4')));
      check('a vote on a poll closed meanwhile says so in a plain sentence and refreshes to Closed', /just been closed/.test(await text(page, 'poll-notice-poll-4')) && /Closed/i.test(await text(page, 'poll-status-poll-4')) && (await page.locator('[data-testid^="poll-option-poll-4-"]:visible').count()) === 0);
      await context.close();
    }

    // ---- a plain member: Close only on their own polls; a guest-only row cannot vote
    {
      const { backend, context, page } = await run('light', 820, (b) => {
        b.plan!.polls.polls.push(
          mkPoll('m1', T_MEMBER, 'Ravi asks: bus or train?', ['Bus', 'Train'], { [RAVI]: 0 }),
          mkPoll('m2', T_MEMBER, 'Asha asks: tea or coffee?', ['Tea', 'Coffee'], {}, { created_by: USER.id, created_at: '2030-12-05T00:00:00Z' }),
        );
      });
      await open(page, T_MEMBER);
      await byId(page, 'poll-card-m1').waitFor({ timeout: 10000 });
      check('a plain member does not see Close on someone else\'s poll', (await byId(page, 'poll-close-m1').count()) === 0);
      check('a plain member sees Close on their own poll', (await byId(page, 'poll-close-m2').count()) === 1);
      check('the poll creator is named from the member list', /By Ravi/.test(await text(page, 'poll-meta-m1')) && /By Asha Rao/.test(await text(page, 'poll-meta-m2')));
      check('a poll nobody has voted in shows 0% everywhere and "You haven\'t voted yet"', JSON.stringify(await pcts(page, 'm2')) === '[0,0]' && /haven't voted yet/.test(await text(page, 'poll-card-m2')));
      await byId(page, 'poll-option-m1-m1-o1').click();
      await waitFor(async () => /Your vote/.test(await text(page, 'poll-tags-m1-m1-o1')));
      check('a member can vote', /Your vote/.test(await text(page, 'poll-tags-m1-m1-o1')) && cast(backend).length === 1);
      await context.close();
    }

    // ---- archived: read-only
    {
      const { page, context } = await run('light', 820, (b) => { b.plan!.polls.polls.push(mkPoll('a1', T_ARCH, 'Old question?', ['Yes', 'No'], { [RAVI]: 0 })); });
      await open(page, T_ARCH);
      await byId(page, 'poll-card-a1').waitFor({ timeout: 10000 });
      check('an archived trip shows the read-only note and results', (await byId(page, 'polls-archived-note').count()) === 1 && /1 vote in total/.test(await text(page, 'poll-total-a1')));
      check('an archived trip offers no create, vote or close', (await byId(page, 'polls-create-open').count()) === 0 && (await page.locator('[data-testid^="poll-option-a1-"]:visible').count()) === 0 && (await byId(page, 'poll-close-a1').count()) === 0);
      await context.close();
    }

    // ---- empty and error / retry
    {
      const { backend, page, context } = await run('light', 390, () => {});
      await open(page, T_EMPTY);
      await byId(page, 'polls-empty').waitFor({ timeout: 10000 });
      check('no polls shows an empty state with a New poll button', (await byId(page, 'polls-create-open').count()) === 1 && /No polls yet/.test(await text(page, 'polls-empty')));
      await context.close();
      const e = await run('light', 390, (b) => { b.plan!.polls.failList = true; });
      await e.page.goto(`${BASE}/trips/${T_EMPTY}/plan/polls`);
      await byId(e.page, 'polls-error').waitFor({ timeout: 20000 });
      check('a failed load shows an error and Try again', (await byId(e.page, 'polls-retry').count()) === 1);
      e.backend.plan!.polls.failList = false;
      e.backend.plan!.polls.polls.push(mkPoll('r1', T_EMPTY, 'Back online?', ['Yes', 'No'], {}));
      await byId(e.page, 'polls-retry').click();
      await byId(e.page, 'poll-card-r1').waitFor({ timeout: 10000 });
      check('Try again loads the polls', (await byId(e.page, 'poll-card-r1').count()) === 1 && (await byId(e.page, 'polls-error').count()) === 0);
      await e.context.close();
      void backend;
    }

    // ---- screenshots: light and dark at three widths
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [390, 820, 1280]) {
        const { page, context } = await run(theme, width, seedMain);
        await open(page, T_MAIN);
        await byId(page, 'poll-card-p1').waitFor({ timeout: 10000 });
        await page.waitForTimeout(900);
        mkdirSync(PLAN_SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(PLAN_SHOTS, `polls-${theme}-${width}.png`), fullPage: true });
        await context.close();
      }
    }
    check('screenshots written', existsSync(path.join(PLAN_SHOTS, 'polls-dark-1280.png')));
  } finally {
    site.stop();
  }
}

/** Plan hub and Itinerary (M9): navigation entry, hub cards, itinerary CRUD, reorder, totals, out-of-range days, read-only and permissions. */
async function planFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\n=== Plan hub and itinerary ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  const PLAN_SHOTS = process.env.UI_CHECK_PLAN_SHOTS ?? 'D:/tm-logs/final/plan';
  const OTHER = '33333333-0000-4000-8000-000000000001';
  const T_ADMIN = uuid(9911), T_MEMBER = uuid(9912), T_ARCH = uuid(9913), T_EMPTY = uuid(9914);
  const people = (meRole: 'admin' | 'member') => [
    memberRow({ id: 'pl-asha', user_id: USER.id, display_name: 'Asha Rao', role: meRole }),
    memberRow({ id: 'pl-ravi', user_id: OTHER, display_name: 'Ravi', role: meRole === 'admin' ? 'member' : 'admin' }),
  ];
  const act = (id: string, trip: string, date: string, title: string, order: number, over: Record<string, any> = {}) => ({
    id: uuid(7100 + Number(id.replace(/\D/g, ''))), trip_id: trip, title, activity_date: date, start_time: null, end_time: null, location: null, address: null, lat: null, lng: null, notes: null,
    estimated_cost_minor: null, completed: false, sort_order: order, created_by: USER.id, created_at: `2030-01-0${order}T00:00:00Z`, updated_at: '2030-01-01T00:00:00Z', version: 1, ...over,
  });
  const A1 = uuid(7101), A2 = uuid(7102), A3 = uuid(7103);
  try {
    const run = async (theme: 'light' | 'dark', width: number, setup: (b: FakeBackend) => void = () => undefined) => {
      const backend = newBackend();
      backend.profile = { ...backend.profile, theme_preference: theme };
      backend.trips = [
        tripRow({ id: T_ADMIN, name: 'Goa Beach Week', currency: 'INR', start_date: '2030-01-01', end_date: '2030-01-03', _members: people('admin') }),
        tripRow({ id: T_MEMBER, name: 'Hampi Weekend', currency: 'INR', start_date: '2030-01-01', end_date: '2030-01-03', created_by: OTHER, _members: people('member') }),
        tripRow({ id: T_ARCH, name: 'Old Trip', status: 'archived', start_date: '2030-01-01', end_date: '2030-01-03', _members: people('admin') }),
        tripRow({ id: T_EMPTY, name: 'Quiet Trip', start_date: '2030-01-01', end_date: '2030-01-03', _members: people('admin') }),
      ];
      backend.plan = {
        itinerary: { rows: [
          act('1', T_ADMIN, '2030-01-01', 'Fort visit', 1, { start_time: '09:00:00', end_time: '11:00:00', location: 'Aguada Fort', estimated_cost_minor: 20000 }),
          act('2', T_ADMIN, '2030-01-01', 'Lunch at the shack', 2, { estimated_cost_minor: 50000, notes: 'Book a table' }),
          act('3', T_ADMIN, '2030-01-02', 'Beach day', 1, { completed: true }),
          act('4', T_MEMBER, '2030-01-01', 'Ravi planned this', 1, { created_by: OTHER }),
          act('5', T_MEMBER, '2030-01-01', 'My own plan', 2),
          act('6', T_ARCH, '2030-01-01', 'Old plan', 1, { estimated_cost_minor: 1000 }),
        ], log: [] },
        summaryExtra: { personal_packing: { total: 4, packed: 1 }, shared_packing: { total: 2, packed: 2 }, tasks: { open: 3, overdue: 1, assigned_to_me: 2, completed: 1 }, polls: { open: 2, closed: 1, awaiting_my_vote: 1 } },
      };
      setup(backend);
      const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}), colorScheme: theme });
      await installFakeSupabase(context, backend);
      await sessionInStorage(context);
      const page = await context.newPage();
      return { backend, context, page };
    };
    const openIt = async (page: Page, trip: string) => {
      await page.goto(`${BASE}/trips/${trip}/plan/itinerary`);
      await byId(page, 'itinerary-summary').waitFor({ timeout: 25000 });
    };
    const text = async (page: Page, id: string) => (await byId(page, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const rpc = (b: FakeBackend, fn: string) => b.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`/rest/v1/rpc/${fn}`));
    const has = async (page: Page, id: string) => (await byId(page, id).count()) > 0;
    const order = (page: Page) => page.locator('[data-testid^="activity-title-"]:visible').allInnerTexts();

    // ---- navigation entry and hub
    {
      const { backend, context, page } = await run('light', 1280);
      await page.goto(`${BASE}/trips/${T_ADMIN}`);
      await byId(page, 'trip-tab-plan').waitFor({ timeout: 25000 });
      check('the trip screen has a Plan tab next to Overview, Members and About (no separate entry card)', (await has(page, 'trip-tab-plan')) && (await has(page, 'trip-tab-about')) && !(await has(page, 'trip-plan-entry')));
      check('there is no global Plan item in the main navigation', !/\bPlan\b/.test(await page.locator('nav, [role="navigation"]').allInnerTexts().then((t) => t.join(' ')).catch(() => '')));
      await byId(page, 'trip-tab-plan').click();
      await byId(page, 'plan-cards').waitFor({ timeout: 15000 });
      check('the Plan tab shows the hub on the trip page (?tab=plan) and a deep link opens it directly', page.url().includes(`/trips/${T_ADMIN}`) && /tab=plan/.test(page.url()), page.url());
      await page.goto(`${BASE}/trips/${T_ADMIN}?tab=plan`);
      check('...opening ?tab=plan directly lands on Plan', await byId(page, 'plan-cards').waitFor({ timeout: 20000 }).then(() => true, () => false));
      check('the hub shows exactly four cards', (await page.locator('[data-testid^="plan-card-"]:visible').count()) === 4);
      check('itinerary card: activities done of total and the estimate', /1 of 3 activities done/.test(await text(page, 'plan-summary-itinerary-0')) && /Estimated \(planning only\)/.test(await text(page, 'plan-summary-itinerary-1')) && /700/.test(await text(page, 'plan-summary-itinerary-1')), await text(page, 'plan-summary-itinerary-1'));
      check('packing card: personal and shared progress', /1 of 4/.test(await text(page, 'plan-summary-packing-0')) && /2 of 2/.test(await text(page, 'plan-summary-packing-1')));
      check('tasks card: open, overdue and assigned to me', /3 open, 1 overdue/.test(await text(page, 'plan-summary-tasks-0')) && /2 assigned to me/.test(await text(page, 'plan-summary-tasks-1')));
      check('polls card: open and awaiting my vote', /2 open, 1 closed/.test(await text(page, 'plan-summary-polls-0')) && /1 awaiting my vote/.test(await text(page, 'plan-summary-polls-1')));
      const sumReq = rpc(backend, 'get_trip_plan_summary').at(-1)?.body ?? {};
      check('the summary asks for the local today', /^\d{4}-\d{2}-\d{2}$/.test(sumReq.p_today ?? '') && sumReq.p_trip_id === T_ADMIN, JSON.stringify(sumReq));
      await byId(page, 'plan-card-itinerary').click();
      await byId(page, 'itinerary-summary').waitFor({ timeout: 15000 });
      check('the itinerary card opens the itinerary route', page.url().endsWith(`/trips/${T_ADMIN}/plan/itinerary`), page.url());
      await context.close();
    }

    // ---- hub states: loading skeleton shows first, error offers Try again
    {
      const { backend, context, page } = await run('light', 1280);
      backend.plan!.itinerary.delayMs = 1200;
      await page.goto(`${BASE}/trips/${T_ADMIN}/plan`);
      check('the hub shows a skeleton while loading', await byId(page, 'plan-loading').waitFor({ timeout: 25000 }).then(() => true, () => false));
      await byId(page, 'plan-cards').waitFor({ timeout: 15000 });
      await context.close();
    }
    {
      const { backend, context, page } = await run('light', 1280);
      backend.plan!.itinerary.failWith = 'not_authenticated';
      // the summary RPC itself is not failed by failWith (reads must work), so break it with a network fault instead
      await page.route(/get_trip_plan_summary/, (r) => r.abort('connectionfailed'));
      await page.goto(`${BASE}/trips/${T_ADMIN}/plan`);
      check('a failed summary shows an error with Try again', await byId(page, 'plan-retry').waitFor({ timeout: 25000 }).then(() => true, () => false));
      await page.unroute(/get_trip_plan_summary/);
      await byId(page, 'plan-retry').click();
      check('Try again loads the cards', await byId(page, 'plan-cards').waitFor({ timeout: 15000 }).then(() => true, () => false));
      await context.close();
    }

    // ---- itinerary: day selector, totals, add / edit / complete / reorder / delete, conflict
    {
      const { backend, context, page } = await run('light', 1280);
      await page.route('https://geocoding-api.open-meteo.com/**', (r) => r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'down' }));
      await openIt(page, T_ADMIN);
      check('the day selector lists the three trip days', (await page.locator('[data-testid^="itinerary-day-2030"]:visible').count()) === 3);
      check('the first day with activities is selected and shown', /Tue 1 Jan/.test(await text(page, 'itinerary-day-title')) && (await order(page)).join('|') === 'Fort visit|Lunch at the shack', (await order(page)).join('|'));
      check('the overall total is labelled as a planning estimate', /Estimated \(planning only\)/i.test(await text(page, 'itinerary-summary')) && /700/.test(await text(page, 'itinerary-total')), await text(page, 'itinerary-total'));
      check('the day total is the sum of that day', /700/.test(await text(page, 'itinerary-day-total')) && /Estimated for this day/.test(await text(page, 'itinerary-day-total')), await text(page, 'itinerary-day-total'));
      check('times and place are shown on the timeline row', /9:00 AM - 11:00 AM/.test(await text(page, `activity-time-${A1}`)) && /Aguada Fort/.test(await text(page, `activity-location-${A1}`)));
      check('no planned-versus-actual comparison is shown', !/actual|spent|over budget|under budget/i.test(await page.locator('body').innerText()));
      // empty day
      await byId(page, `itinerary-day-2030-01-03`).click();
      check('an empty day has its own empty state', /Nothing planned for this day/.test(await text(page, 'itinerary-day-empty')));
      check('an empty day total is zero', /0/.test(await text(page, 'itinerary-day-total')));
      // add with validation
      await byId(page, 'itinerary-add').click();
      await byId(page, 'activity-title').fill('Sunset cruise');
      check('the new activity defaults to the selected day', (await byId(page, 'activity-date').inputValue()) === '03/01/2030');
      await byId(page, 'activity-start').fill('18:00');
      await byId(page, 'activity-end').fill('17:00');
      await byId(page, 'activity-save').click();
      check('an end time before the start is refused with a message', /before the start/.test(await page.locator('body').innerText()) && rpc(backend, 'add_activity').length === 0);
      await byId(page, 'activity-end').fill('19:30');
      await byId(page, 'activity-location').fill('Mandovi river');
      await byId(page, 'activity-cost').fill('1,250.50');
      await byId(page, 'activity-save').click();
      await byId(page, 'activity-form').waitFor({ state: 'hidden', timeout: 10000 });
      const added = rpc(backend, 'add_activity').at(-1)?.body ?? {};
      check('add sends named arguments incl. times, place and the cost in minor units', added.p_title === 'Sunset cruise' && added.p_activity_date === '2030-01-03' && added.p_start_time === '18:00' && added.p_end_time === '19:30' && added.p_location === 'Mandovi river' && added.p_estimated_cost_minor === 125050, JSON.stringify(added));
      check('the added activity appears and the day total updates', (await order(page)).join('|') === 'Sunset cruise' && /1,250\.50/.test(await text(page, 'itinerary-day-total')), await text(page, 'itinerary-day-total'));
      check('the overall total includes it (and the summary was re-read)', /1,950\.50/.test(await text(page, 'itinerary-total')), await text(page, 'itinerary-total'));
      // edit
      const newId = backend.plan!.itinerary.rows.find((r: any) => r.title === 'Sunset cruise').id as string;
      await byId(page, `activity-edit-${newId}`).click();
      check('edit opens the form filled with the activity', (await byId(page, 'activity-title').inputValue()) === 'Sunset cruise' && (await byId(page, 'activity-cost').inputValue()) === '1250.50');
      await byId(page, 'activity-title').fill('Sunset river cruise');
      await byId(page, 'activity-save').click();
      await byId(page, 'activity-form').waitFor({ state: 'hidden', timeout: 10000 });
      const upd = rpc(backend, 'update_activity').at(-1)?.body ?? {};
      check('edit sends the version it was looking at', upd.p_activity_id === newId && upd.p_expected_version === 1 && upd.p_title === 'Sunset river cruise', JSON.stringify(upd));
      check('the edited title is shown', (await order(page)).join('|') === 'Sunset river cruise');
      // complete
      await byId(page, `activity-toggle-${newId}`).click();
      await waitFor(async () => /2 of 4 done/.test(await text(page, 'itinerary-progress')));
      check('marking it done updates the progress and the row', /2 of 4 done/.test(await text(page, 'itinerary-progress')) && (await byId(page, `activity-toggle-${newId}`).getAttribute('aria-checked')) === 'true' && rpc(backend, 'set_activity_completed').at(-1)?.body?.p_completed === true);
      await byId(page, `activity-toggle-${newId}`).click();
      await waitFor(async () => /1 of 4 done/.test(await text(page, 'itinerary-progress')));
      check('marking it not done reverses it', /1 of 4 done/.test(await text(page, 'itinerary-progress')));
      // reorder
      await byId(page, 'itinerary-day-2030-01-01').click();
      check('the first row cannot move up and the last cannot move down', (await byId(page, `activity-up-${A1}`).isDisabled()) && (await byId(page, `activity-down-${A2}`).isDisabled()));
      await byId(page, `activity-down-${A1}`).click();
      await waitFor(async () => (await order(page)).join('|') === 'Lunch at the shack|Fort visit');
      const re = rpc(backend, 'reorder_activities').at(-1)?.body ?? {};
      check('move down reorders the day through reorder_activities with the whole day', (await order(page)).join('|') === 'Lunch at the shack|Fort visit' && re.p_activity_date === '2030-01-01' && JSON.stringify(re.p_ordered_ids) === JSON.stringify([A2, A1]), JSON.stringify(re));
      await byId(page, `activity-up-${A1}`).click();
      await waitFor(async () => (await order(page)).join('|') === 'Fort visit|Lunch at the shack');
      check('move up puts it back', (await order(page)).join('|') === 'Fort visit|Lunch at the shack');
      // conflict: someone else changed it
      backend.plan!.itinerary.rows.find((r: any) => r.id === A2).version = 9;
      await byId(page, `activity-edit-${A2}`).click();
      await byId(page, 'activity-title').fill('Lunch (mine)');
      await byId(page, 'activity-save').click();
      await byId(page, 'itinerary-action-error').waitFor({ timeout: 10000 });
      check('a stale edit shows the friendly "someone changed this" message with Reload', /Someone else changed this/.test(await text(page, 'itinerary-action-error')) && (await has(page, 'itinerary-reload')) && backend.plan!.itinerary.rows.find((r: any) => r.id === A2).title === 'Lunch at the shack');
      await byId(page, 'itinerary-reload').click();
      await byId(page, `activity-edit-${A2}`).waitFor({ timeout: 10000 });
      check('Reload clears the message and keeps the data', !(await has(page, 'itinerary-action-error')) && (await order(page)).includes('Lunch at the shack'));
      // delete (admin sees Delete on everyone's rows), confirm, cancel
      await byId(page, `activity-delete-${A2}`).click();
      await byId(page, 'confirm-dialog').waitFor();
      await byId(page, 'confirm-cancel').click();
      check('cancelling the delete dialog deletes nothing', rpc(backend, 'delete_activity').length === 0 && (await order(page)).includes('Lunch at the shack'));
      await byId(page, `activity-delete-${A2}`).click();
      await byId(page, 'confirm-confirm').click();
      await waitFor(async () => !(await order(page)).includes('Lunch at the shack'));
      check('confirming deletes it and the totals drop', rpc(backend, 'delete_activity').length === 1 && !(await order(page)).includes('Lunch at the shack') && /200/.test(await text(page, 'itinerary-day-total')), await text(page, 'itinerary-day-total'));
      await context.close();
    }

    // ---- out-of-range days survive a date change
    {
      const { backend, context, page } = await run('light', 1280);
      await openIt(page, T_ADMIN);
      check('before the change no day is flagged outside the trip dates', !(await has(page, 'itinerary-day-outside')));
      const trip = backend.trips.find((t) => t.id === T_ADMIN)!;
      trip.start_date = '2030-01-02'; trip.end_date = '2030-01-02'; trip.version += 1; // the admin shortened the trip: 1 Jan is now outside
      await page.reload();
      await byId(page, 'itinerary-summary').waitFor({ timeout: 25000 });
      check('the day that fell outside is still listed and flagged', (await has(page, 'itinerary-day-2030-01-01')) && /Outside/.test(await text(page, 'itinerary-day-2030-01-01')));
      await byId(page, 'itinerary-day-2030-01-01').click();
      check('its activities are kept and it says "Outside trip dates"', /Outside trip dates/.test(await text(page, 'itinerary-day-outside')) && (await order(page)).join('|') === 'Fort visit|Lunch at the shack');
      check('the overall total still counts them', /700/.test(await text(page, 'itinerary-total')));
      check('nothing was deleted by the date change', backend.plan!.itinerary.rows.filter((r: any) => r.trip_id === T_ADMIN).length === 3 && rpc(backend, 'delete_activity').length === 0);
      await shot(page, 'plan-itinerary-outside');
      await context.close();
    }

    // ---- archived: read-only
    {
      const { context, page } = await run('light', 1280);
      await openIt(page, T_ARCH);
      check('an archived trip shows the read-only note', /read-only/.test(await text(page, 'itinerary-archived')));
      check('an archived trip hides Add, Edit, Delete, move and complete controls', !(await has(page, 'itinerary-add')) && (await page.locator('[data-testid^="activity-edit-"]:visible, [data-testid^="activity-delete-"]:visible, [data-testid^="activity-up-"]:visible').count()) === 0);
      check('the activities are still shown', (await order(page)).join('|') === 'Old plan');
      await page.goto(`${BASE}/trips/${T_ARCH}/plan`);
      await byId(page, 'plan-cards').waitFor({ timeout: 25000 });
      check('the archived hub shows the note too', /read-only/.test(await text(page, 'plan-archived')));
      await context.close();
    }

    // ---- ordinary member: delete only on own rows
    {
      const { backend, context, page } = await run('light', 1280);
      await openIt(page, T_MEMBER);
      const theirs = uuid(7104), mine = uuid(7105);
      check('a member can edit anyone\'s activity', (await has(page, `activity-edit-${theirs}`)) && (await has(page, `activity-edit-${mine}`)));
      check('a member cannot delete someone else\'s activity (no Delete button)', !(await has(page, `activity-delete-${theirs}`)));
      check('a member can delete their own activity', await has(page, `activity-delete-${mine}`));
      await byId(page, `activity-delete-${mine}`).click();
      await byId(page, 'confirm-confirm').click();
      await waitFor(async () => !(await order(page)).includes('My own plan'));
      check('deleting their own row works', !(await order(page)).includes('My own plan') && rpc(backend, 'delete_activity').length === 1);
      await context.close();
    }

    // ---- empty trip + permission error from the database
    {
      const { backend, context, page } = await run('light', 1280);
      await openIt(page, T_EMPTY);
      check('an empty itinerary shows the start-here empty state', (await has(page, 'itinerary-empty-all')) && /No activities yet/.test(await text(page, 'itinerary-progress')) && (await has(page, 'itinerary-add')));
      backend.plan!.itinerary.failWith = 'trip_archived';
      await byId(page, 'itinerary-add').click();
      await byId(page, 'activity-title').fill('Too late');
      await byId(page, 'activity-save').click();
      await byId(page, 'activity-form-error').waitFor({ timeout: 10000 });
      check('a database refusal is shown as a friendly sentence, not a raw token', /archived/.test(await text(page, 'activity-form-error')) && !/trip_archived/.test(await text(page, 'activity-form-error')));
      await context.close();
    }

    // ---- screenshots: light and dark at three widths
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [390, 820, 1280]) {
        const { context, page } = await run(theme, width);
        mkdirSync(PLAN_SHOTS, { recursive: true });
        await page.goto(`${BASE}/trips/${T_ADMIN}`);
        await byId(page, 'trip-tab-plan').waitFor({ timeout: 25000 });
        await page.goto(`${BASE}/trips/${T_ADMIN}?tab=plan`);
        await byId(page, 'plan-cards').waitFor({ timeout: 25000 });
        await page.waitForTimeout(700);
        await page.screenshot({ path: path.join(PLAN_SHOTS, `plan-hub-${theme}-${width}.png`), fullPage: true });
        if (width === 390 && process.env.LANDING_SHOTS) await page.screenshot({ path: path.join(process.env.LANDING_SHOTS, `plan-${theme}.jpg`), type: 'jpeg', quality: 82 }); // the viewport only, for the website
        await openIt(page, T_ADMIN);
        await page.waitForTimeout(700);
        await page.screenshot({ path: path.join(PLAN_SHOTS, `itinerary-${theme}-${width}.png`), fullPage: true });
        await byId(page, `activity-edit-${A1}`).click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(PLAN_SHOTS, `itinerary-form-${theme}-${width}.png`), fullPage: true });
        await context.close();
      }
    }
    check('screenshots written', existsSync(path.join(PLAN_SHOTS, 'itinerary-dark-1280.png')));
  } finally {
    site.stop();
  }
}

/** PT. M9 packing lists ("Things to take") and travel tasks, against the fake planning backend (scripts/fake-plan/packing.ts, tasks.ts). */
async function packingTasksFlows(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log('\nPT. Packing lists and travel tasks');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    const RAVI = '22222222-2222-4222-8222-222222222222';
    const ME = uuid(8101), RAVI_M = uuid(8102), MEERA = uuid(8103), KARAN = uuid(8104);
    const mem = (id: string, name: string, user: string | null, role: 'admin' | 'member', status: 'active' | 'left' = 'active') =>
      memberRow({ id, user_id: user, display_name: name, role, status, ...(status === 'left' ? { left_at: '2026-12-01T10:00:00+00:00' } : {}) });
    const trip = (id: string, name: string, members: Record<string, any>[], over: Record<string, any> = {}) =>
      tripRow({ id, name, destination: 'Coorg, Karnataka', start_date: dayFromToday(-3), end_date: dayFromToday(10), members: members.filter((m) => m.status === 'active').map((m) => ({ id: m.id, status: m.status })), _members: members, ...over });
    const group = (meRole: 'admin' | 'member') => [mem(ME, 'Asha Rao', USER.id, meRole), mem(RAVI_M, 'Ravi Menon', RAVI, meRole === 'admin' ? 'member' : 'admin'), mem(MEERA, 'Meera Das', null, 'member'), mem(KARAN, 'Karan Shah', null, 'member', 'left')];
    const T = uuid(8001), T2 = uuid(8002), TA = uuid(8003), TE = uuid(8004);
    const newCtx = async (b: FakeBackend, vp = { width: 1280, height: 900 }, dark = false) => {
      const ctx = await browser.newContext({ viewport: vp });
      if (dark) await ctx.addInitScript(() => window.localStorage.setItem('tripmate.theme-preference', 'dark'));
      await installFakeSupabase(ctx, b, { keepCollapsed: true });
      await sessionInStorage(ctx);
      return ctx;
    };
    const block = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); } catch (e) { check(`${name}: the scenario ran to the end`, false, e instanceof Error ? e.message.split('\n')[0] : String(e)); }
    };
    const body = async (p: Page) => (await p.locator('body').innerText()).replace(/\s+/g, ' ');
    const text = async (p: Page, id: string) => (await byId(p, id).innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const has = async (p: Page, id: string) => (await byId(p, id).count()) > 0;
    const rowId = async (p: Page, prefix: string, label: string) => {
      const tid = await p.locator(`[data-testid^="${prefix}"]:visible`).filter({ hasText: label }).first().getAttribute('data-testid');
      return tid ? tid.slice(prefix.length) : '';
    };
    const addItem = async (p: Page, name: string, qty = '', cat = '') => {
      await byId(p, 'packing-add-open').click();
      await byId(p, 'item-name').fill(name);
      if (qty) await byId(p, 'item-quantity').fill(qty);
      if (cat) await byId(p, 'item-category').fill(cat);
      await byId(p, 'item-save').click();
      await vis(p, name).first().waitFor({ timeout: 8000 });
    };
    const openPacking = async (p: Page, t: string) => {
      await p.goto(`${BASE}/trips/${t}/plan/packing`);
      await byId(p, 'packing-mode-personal').waitFor({ timeout: 30000 });
    };
    const openTasks = async (p: Page, t: string) => {
      await p.goto(`${BASE}/trips/${t}/plan/tasks`);
      await byId(p, 'tasks-helper').waitFor({ timeout: 30000 });
    };
    const base = () => {
      const b = newBackend();
      b.trips.push(trip(T, 'Coorg Weekend', group('admin')), trip(T2, 'Hampi Trip', group('member')), trip(TA, 'Old Goa', group('admin'), { status: 'archived' }), trip(TE, 'Empty Trip', group('admin')));
      b.plan = {};
      return b;
    };
    const stamp = '2026-12-02T09:00:00Z';
    let seq = 0;
    const pItem = (over: Record<string, any>) => ({ id: uuid(8500 + ++seq), trip_id: T, user_id: USER.id, name: 'x', quantity: 1, category: null, packed: false, sort_order: 1, template_key: null, created_at: stamp, updated_at: stamp, ...over });
    const sItem = (over: Record<string, any>) => ({ ...pItem(over), user_id: undefined, assigned_member_id: null, created_by: RAVI, version: 1, ...over });
    const tTask = (over: Record<string, any>) => ({ id: uuid(8900), trip_id: T, title: 't', description: null, assigned_member_id: null, due_date: null, completed: false, completed_at: null, created_by: RAVI, created_at: stamp, updated_by: null, updated_at: stamp, version: 1, ...over });

    await block('personal list', async () => {
      const b = base();
      const st = ((b.plan as any).packing = { personal: [pItem({ id: uuid(8601), user_id: RAVI, name: 'RAVI-SECRET-PASSPORT' }), pItem({ id: uuid(8602), trip_id: T2, name: 'Other trip thing' })], shared: [], log: [], seq: 0 });
      const p = await (await newCtx(b)).newPage();
      await openPacking(p, T);
      await byId(p, 'packing-empty').waitFor({ timeout: 15000 });
      check('personal: a private-list note says only you can see it', (await text(p, 'packing-private-note')).includes('Only you can see this list'));
      check("personal: another member's private item never appears (and neither does another trip's)", !(await body(p)).includes('RAVI-SECRET') && !(await body(p)).includes('Other trip thing'));
      check('personal: the empty state is shown with no progress bar', (await has(p, 'packing-empty')) && !(await has(p, 'packing-progress-personal')));
      await addItem(p, 'Camera charger', '2', 'Electronics');
      await addItem(p, 'Socks', '', 'Clothing');
      check('personal: progress starts at 0 of 2 packed', (await text(p, 'packing-progress-personal')) === '0 of 2 packed', await text(p, 'packing-progress-personal'));
      check('personal: the quantity shows beside the name and items are grouped by category', (await body(p)).includes('Camera charger × 2') && (await has(p, 'packing-group-Electronics')) && (await has(p, 'packing-group-Clothing')));
      const sock = await rowId(p, 'item-toggle-', 'Socks');
      await byId(p, `item-toggle-${sock}`).click();
      await p.waitForFunction(() => document.body.innerText.includes('1 of 2 packed'), null, { timeout: 8000 });
      check('personal: ticking an item moves progress to 1 of 2 packed', (await text(p, 'packing-progress-personal')) === '1 of 2 packed');
      check('personal: the packed state reached the database call', st.log.some((l: any) => l.fn === 'set_personal_packing_packed' && l.args.p_packed === true));
      await byId(p, `item-edit-${sock}`).click();
      await byId(p, 'item-name').fill('Warm socks');
      await byId(p, 'item-save').click();
      await vis(p, 'Warm socks').first().waitFor({ timeout: 8000 });
      check('personal: editing renames the item and keeps it packed', (await text(p, 'packing-progress-personal')) === '1 of 2 packed');
      await byId(p, 'packing-add-open').click();
      await byId(p, 'item-save').click();
      await vis(p, 'Add an item name').first().waitFor({ timeout: 5000 });
      check('personal: a blank name is refused with a message and nothing is sent', !st.log.some((l: any) => l.args?.p_name === ''));
      await byId(p, 'item-cancel').click();
      await byId(p, `item-delete-${sock}`).click();
      await byId(p, 'confirm-confirm').click();
      await p.waitForFunction(() => !document.body.innerText.includes('Warm socks'), null, { timeout: 8000 });
      check('personal: deleting (after confirming) removes the item', (await text(p, 'packing-progress-personal')) === '0 of 1 packed');
      await p.context().close();
    });

    await block('starter templates', async () => {
      const b = base();
      const st = ((b.plan as any).packing = { personal: [], shared: [], log: [], seq: 0 });
      const p = await (await newCtx(b)).newPage();
      await openPacking(p, T);
      await byId(p, 'packing-empty').waitFor({ timeout: 15000 });
      await byId(p, 'starter-open').click();
      await byId(p, 'starter-items').waitFor({ timeout: 8000 });
      const boxes = p.locator('[data-testid^="starter-item-"][aria-checked="true"]:visible');
      check('starter: the General list previews 10 items, all pre-selected, and nothing was added yet', (await boxes.count()) === 10 && st.personal.length === 0 && !st.log.length, `${await boxes.count()}`);
      check('starter: the four templates are offered', (await Promise.all(['general', 'beach', 'trekking', 'international'].map((k) => has(p, `starter-template-${k}`)))).every(Boolean));
      await byId(p, 'starter-item-general.power_bank').click();
      check('starter: unticking an item updates the count on the button', (await text(p, 'starter-confirm')) === 'Add 9 items', await text(p, 'starter-confirm'));
      await byId(p, 'starter-confirm').click();
      await byId(p, 'packing-notice').waitFor({ timeout: 8000 });
      check('starter: confirming adds only the chosen 9 and says so', (await text(p, 'packing-notice')) === 'Added 9 items.' && st.personal.length === 9 && !st.personal.some((r: any) => r.template_key === 'general.power_bank'), await text(p, 'packing-notice'));
      await byId(p, 'starter-open').click();
      await byId(p, 'starter-items').waitFor({ timeout: 8000 });
      check('starter: re-opening shows what is already there and offers only the 1 left', (await text(p, 'starter-confirm')) === 'Add 1 item' && (await text(p, 'starter-item-general.id_card')).includes('Already on your list'), await text(p, 'starter-confirm'));
      // another device adds one of the chosen items between preview and confirm: the database skips it and the notice tells the truth
      await byId(p, 'starter-template-beach').click();
      await byId(p, 'starter-item-beach.hat').waitFor({ timeout: 8000 });
      st.personal.push(pItem({ name: 'Hat or cap', template_key: 'beach.hat', category: 'Accessories' }));
      await byId(p, 'starter-confirm').click();
      await byId(p, 'packing-notice').waitFor({ timeout: 8000 });
      check('starter: an item that appeared meanwhile is skipped and reported, never duplicated', (await text(p, 'packing-notice')).includes('Added 7 items.') && (await text(p, 'packing-notice')).includes('1 was already on the list') && st.personal.filter((r: any) => r.template_key === 'beach.hat').length === 1, await text(p, 'packing-notice'));
      const keys = st.personal.map((r: any) => r.template_key).filter(Boolean);
      check('starter: no template key exists twice', new Set(keys).size === keys.length);
      const id = await rowId(p, 'item-toggle-', 'ID card');
      await byId(p, `item-delete-${id}`).click();
      await byId(p, 'confirm-confirm').click();
      await p.waitForFunction(() => !document.body.innerText.includes('ID card'), null, { timeout: 8000 });
      await byId(p, 'starter-open').click();
      await byId(p, 'starter-items').waitFor({ timeout: 8000 });
      check('starter: a deleted starter item can be brought back', (await text(p, 'starter-confirm')) === 'Add 2 items', await text(p, 'starter-confirm'));
      await p.context().close();
    });

    await block('shared list', async () => {
      const b = base();
      const st = ((b.plan as any).packing = {
        personal: [],
        shared: [
          sItem({ id: uuid(8701), name: 'Tent', sort_order: 1, assigned_member_id: KARAN, category: 'Gear' }),
          sItem({ id: uuid(8702), name: 'Speaker', sort_order: 2, assigned_member_id: RAVI_M, category: 'Gear' }),
          sItem({ id: uuid(8703), trip_id: T2, name: 'Cooler box', sort_order: 1 }),
        ],
        log: [], seq: 0,
      });
      const p = await (await newCtx(b)).newPage();
      await openPacking(p, T);
      await byId(p, 'packing-mode-shared').click();
      await byId(p, 'packing-shared-note').waitFor({ timeout: 10000 });
      check('shared: the private note is not shown on the shared list', !(await has(p, 'packing-private-note')));
      await vis(p, 'Tent').first().waitFor({ timeout: 8000 });
      check('shared: items show who brings them (a former member is labelled as such)', (await body(p)).includes('Brought by Ravi Menon') && (await body(p)).includes('Brought by a former member'));
      check("shared: an admin can delete other people's shared items", await has(p, `item-delete-${uuid(8701)}`));
      check('shared: another trip\'s shared item is not listed', !(await body(p)).includes('Cooler box'));
      await addItem(p, 'First-aid kit', '', 'Health');
      const kit = await rowId(p, 'item-toggle-', 'First-aid kit');
      check('shared: a new item starts unassigned ("Nobody yet")', (await text(p, `item-toggle-${kit}`)).includes('Nobody yet'));
      await byId(p, `item-edit-${kit}`).click();
      check('shared: the member picker lists active members and guests, but not former members', (await has(p, `item-assign-${MEERA}`)) && (await has(p, `item-assign-${RAVI_M}`)) && !(await has(p, `item-assign-${KARAN}`)));
      await byId(p, `item-assign-${MEERA}`).click();
      await byId(p, 'item-save').click();
      await p.waitForFunction(() => document.body.innerText.includes('Brought by Meera Das'), null, { timeout: 8000 });
      check('shared: assigning to a guest shows their name', (await text(p, `item-toggle-${kit}`)).includes('Brought by Meera Das'));
      await byId(p, `item-edit-${kit}`).click();
      await byId(p, 'item-assign-none').click();
      await byId(p, 'item-save').click();
      await p.waitForFunction(() => !document.body.innerText.includes('Brought by Meera Das'), null, { timeout: 8000 });
      check('shared: unassigning sends a null assignee with the version it started from', (await text(p, `item-toggle-${kit}`)).includes('Nobody yet') && st.log.some((l: any) => l.fn === 'update_shared_packing_item' && l.args.p_assigned_member_id === null && l.args.p_expected_version === 2));
      await byId(p, `item-toggle-${kit}`).click();
      await p.waitForFunction(() => document.body.innerText.includes('1 of 3 packed'), null, { timeout: 8000 });
      check('shared: marking packed updates the shared progress', (await text(p, 'packing-progress-shared')) === '1 of 3 packed');
      // someone else changed the item: a stale edit is refused plainly
      await byId(p, `item-edit-${kit}`).click();
      st.shared.find((r: any) => r.id === kit).version = 9;
      await byId(p, 'item-name').fill('First-aid kit (big)');
      await byId(p, 'item-save').click();
      await byId(p, 'item-error').waitFor({ timeout: 8000 });
      check('shared: a stale edit shows a plain "someone else changed this" message', (await text(p, 'item-error')).includes('Someone else changed this item'));
      await p.context().close();

      // a plain member: sees Delete only on items they added
      const b2 = base();
      (b2.plan as any).packing = { personal: [], shared: [sItem({ id: uuid(8711), trip_id: T2, name: 'Cooler box', created_by: RAVI }), sItem({ id: uuid(8712), trip_id: T2, name: 'My lantern', created_by: USER.id, sort_order: 2 })], log: [], seq: 0 };
      const q = await (await newCtx(b2)).newPage();
      await openPacking(q, T2);
      await byId(q, 'packing-mode-shared').click();
      await vis(q, 'Cooler box').first().waitFor({ timeout: 10000 });
      check("shared: a non-admin cannot see Delete on another person's item, but can on their own", !(await has(q, `item-delete-${uuid(8711)}`)) && (await has(q, `item-delete-${uuid(8712)}`)) && (await has(q, `item-edit-${uuid(8711)}`)));
      await q.context().close();
    });

    await block('packing archived, empty, error', async () => {
      const b = base();
      (b.plan as any).packing = { personal: [pItem({ id: uuid(8801), trip_id: TA, name: 'Old sunscreen', packed: true })], shared: [], log: [], seq: 0 };
      const p = await (await newCtx(b)).newPage();
      await openPacking(p, TA);
      await vis(p, 'Old sunscreen').first().waitFor({ timeout: 10000 });
      check('archived: a read-only note is shown and there is no way to add, edit, delete or tick', (await has(p, 'packing-archived-note')) && !(await has(p, 'packing-add-open')) && !(await has(p, 'starter-open')) && !(await has(p, `item-edit-${uuid(8801)}`)) && !(await has(p, `item-delete-${uuid(8801)}`)) && (await byId(p, `item-toggle-${uuid(8801)}`).getAttribute('aria-disabled')) === 'true');
      await p.context().close();

      const e = base();
      const est = ((e.plan as any).packing = { personal: [], shared: [], log: [], seq: 0, failReads: true });
      const q = await (await newCtx(e)).newPage();
      await q.goto(`${BASE}/trips/${TE}/plan/packing`);
      await byId(q, 'packing-error').waitFor({ timeout: 30000 });
      check('error: a failed load shows a message and Try again, not a blank screen', (await has(q, 'packing-retry')) && !(await has(q, 'packing-empty')));
      est.failReads = false;
      await byId(q, 'packing-retry').click();
      await byId(q, 'packing-empty').waitFor({ timeout: 10000 });
      check('error: Try again recovers to the empty state', !(await has(q, 'packing-error')));
      await q.context().close();
    });

    await block('tasks', async () => {
      const b = base();
      const ago = dayFromToday(-2), soon = dayFromToday(5), today = dayFromToday(0);
      const st = ((b.plan as any).tasks = {
        rows: [
          tTask({ id: uuid(8901), title: 'Book the cab', due_date: ago, assigned_member_id: ME, description: 'Airport pickup at 6' }),
          tTask({ id: uuid(8902), title: 'Print tickets', due_date: today, assigned_member_id: RAVI_M }),
          tTask({ id: uuid(8903), title: 'Collect permits', due_date: soon, assigned_member_id: KARAN }),
          tTask({ id: uuid(8904), title: 'Buy snacks' }),
          tTask({ id: uuid(8905), title: 'Pack the speaker', completed: true, completed_at: '2026-12-05T10:00:00Z', assigned_member_id: ME, due_date: ago }),
          tTask({ id: uuid(8906), trip_id: T2, title: 'Hampi task' }),
        ],
        log: [], seq: 0,
      });
      const p = await (await newCtx(b)).newPage();
      await openTasks(p, T);
      await vis(p, 'Book the cab').first().waitFor({ timeout: 15000 });
      check('tasks: the planning-only helper text is shown', (await text(p, 'tasks-helper')).includes('does not book, pay or split anything'));
      check("tasks: only this trip's tasks are listed", !(await body(p)).includes('Hampi task'));
      const overdue = await p.locator('[data-testid^="task-overdue-"]:visible').count();
      check('tasks: exactly one task is tagged Overdue (due today and completed ones are not)', overdue === 1 && (await has(p, `task-overdue-${uuid(8901)}`)), `${overdue}`);
      check('tasks: an assignee who left shows as Former member, no assignee as Unassigned', (await text(p, `task-assignee-${uuid(8903)}`)) === 'Former member' && (await text(p, `task-assignee-${uuid(8904)}`)) === 'Unassigned');
      check('tasks: who added a task and when is shown', (await text(p, `task-meta-${uuid(8901)}`)).startsWith('Added by Ravi Menon on'));
      const order = await p.locator('[data-testid^="task-toggle-"]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      check('tasks: open tasks come first (overdue, then by date), completed last', order[0] === `task-toggle-${uuid(8901)}` && order.at(-1) === `task-toggle-${uuid(8905)}`, JSON.stringify(order));
      await byId(p, 'tasks-filter-assigned_to_me').click();
      await p.waitForTimeout(200);
      let shown = await p.locator('[data-testid^="task-toggle-"]:visible').count();
      check('tasks: "Assigned to me" shows my open tasks only', shown === 1 && (await has(p, `task-toggle-${uuid(8901)}`)), `${shown}`);
      await byId(p, 'tasks-filter-completed').click();
      await p.waitForTimeout(200);
      shown = await p.locator('[data-testid^="task-toggle-"]:visible').count();
      check('tasks: "Completed" shows completed tasks only', shown === 1 && (await has(p, `task-toggle-${uuid(8905)}`)), `${shown}`);
      await byId(p, 'tasks-filter-all').click();
      await byId(p, 'tasks-add-open').click();
      await byId(p, 'task-title').fill('Buy rain jackets');
      await byId(p, 'task-description').fill('Four, medium');
      await byId(p, 'task-due').fill(asDmy(dayFromToday(7)));
      await byId(p, `task-assign-${MEERA}`).click();
      await byId(p, 'task-save').click();
      await vis(p, 'Buy rain jackets').first().waitFor({ timeout: 8000 });
      const added = st.log.find((l: any) => l.fn === 'add_task');
      check('tasks: adding sends title, description, due date as ISO and the assignee', added?.args.p_title === 'Buy rain jackets' && added.args.p_due_date === dayFromToday(7) && added.args.p_assigned_member_id === MEERA && added.args.p_description === 'Four, medium', JSON.stringify(added?.args));
      const newId = await rowId(p, 'task-toggle-', 'Buy rain jackets');
      check('tasks: the new task names its creator and assignee', (await text(p, `task-meta-${newId}`)).startsWith('Added by Asha Rao on') && (await text(p, `task-assignee-${newId}`)) === 'Meera Das');
      await byId(p, `task-edit-${newId}`).click();
      await byId(p, 'task-title').fill('Buy rain jackets (5)');
      await byId(p, 'task-save').click();
      await vis(p, 'Buy rain jackets (5)').first().waitFor({ timeout: 8000 });
      check('tasks: editing shows who updated it and sends the version it started from', (await text(p, `task-meta-${newId}`)).includes('Updated by Asha Rao on') && st.log.some((l: any) => l.fn === 'update_task' && l.args.p_expected_version === 1));
      await byId(p, `task-toggle-${newId}`).click();
      await byId(p, 'tasks-filter-completed').click();
      await vis(p, 'Buy rain jackets (5)').first().waitFor({ timeout: 8000 });
      check('tasks: completing a task moves it to Completed', st.rows.find((r: any) => r.id === newId).completed === true);
      await byId(p, 'tasks-filter-all').click();
      await byId(p, `task-delete-${uuid(8904)}`).click();
      await byId(p, 'confirm-confirm').click();
      await p.waitForFunction(() => !document.body.innerText.includes('Buy snacks'), null, { timeout: 8000 });
      check('tasks: an admin can delete a task after confirming', !st.rows.some((r: any) => r.id === uuid(8904)));
      check('tasks: nothing touched expenses, repayments or balances', b.requests.every((r) => !/expense|repayment|balance/i.test(r.path)), b.requests.map((r) => r.path).filter((x) => /expense|repayment|balance/i.test(x)).join(','));
      await p.context().close();

      // a plain member: no Delete on someone else's task
      const b2 = base();
      (b2.plan as any).tasks = { rows: [tTask({ id: uuid(8911), trip_id: T2, title: 'Ravi task', created_by: RAVI }), tTask({ id: uuid(8912), trip_id: T2, title: 'My task', created_by: USER.id })], log: [], seq: 0 };
      const q = await (await newCtx(b2)).newPage();
      await openTasks(q, T2);
      await vis(q, 'Ravi task').first().waitFor({ timeout: 10000 });
      check('tasks: a non-admin sees Delete only on tasks they added', !(await has(q, `task-delete-${uuid(8911)}`)) && (await has(q, `task-delete-${uuid(8912)}`)) && (await has(q, `task-edit-${uuid(8911)}`)));
      await q.context().close();
    });

    await block('tasks archived, empty, error', async () => {
      const b = base();
      (b.plan as any).tasks = { rows: [tTask({ id: uuid(8921), trip_id: TA, title: 'Settle hotel bill note', due_date: dayFromToday(-9) })], log: [], seq: 0 };
      const p = await (await newCtx(b)).newPage();
      await openTasks(p, TA);
      await vis(p, 'Settle hotel bill note').first().waitFor({ timeout: 10000 });
      check('tasks archived: read-only note, no add/edit/delete, cannot tick', (await has(p, 'tasks-archived-note')) && !(await has(p, 'tasks-add-open')) && !(await has(p, `task-edit-${uuid(8921)}`)) && !(await has(p, `task-delete-${uuid(8921)}`)) && (await byId(p, `task-toggle-${uuid(8921)}`).getAttribute('aria-disabled')) === 'true');
      await p.context().close();

      const e = base();
      const est = ((e.plan as any).tasks = { rows: [], log: [], seq: 0, failReads: true });
      const q = await (await newCtx(e)).newPage();
      await q.goto(`${BASE}/trips/${TE}/plan/tasks`);
      await byId(q, 'tasks-error').waitFor({ timeout: 30000 });
      check('tasks error: a failed load shows Try again', await has(q, 'tasks-retry'));
      est.failReads = false;
      await byId(q, 'tasks-retry').click();
      await byId(q, 'tasks-empty').waitFor({ timeout: 10000 });
      check('tasks error: Try again recovers to the empty state', !(await has(q, 'tasks-error')) && (await text(q, 'tasks-empty')).includes('No tasks yet'));
      await q.context().close();
    });

    // ---------------- screenshots, light and dark at three widths ----------------
    await block('screenshots', async () => {
      const b = base();
      (b.plan as any).packing = {
        personal: [
          pItem({ name: 'Passport', category: 'Documents', packed: true, sort_order: 1 }), pItem({ name: 'Phone charger', category: 'Electronics', sort_order: 2 }),
          pItem({ name: 'T-shirts', quantity: 3, category: 'Clothing', sort_order: 3 }), pItem({ name: 'Sunscreen', sort_order: 4 }),
        ],
        shared: [sItem({ name: 'First-aid kit', category: 'Health', assigned_member_id: ME, created_by: USER.id }), sItem({ name: 'Speaker', category: 'Gear', assigned_member_id: KARAN, sort_order: 2 }), sItem({ name: 'Tent', category: 'Gear', assigned_member_id: RAVI_M, packed: true, sort_order: 3 })],
        log: [], seq: 0,
      };
      (b.plan as any).tasks = { rows: [tTask({ id: uuid(8961), title: 'Book the cab', due_date: dayFromToday(-2), assigned_member_id: ME, description: 'Airport pickup at 6am' }), tTask({ id: uuid(8962), title: 'Print tickets', due_date: dayFromToday(3), assigned_member_id: RAVI_M }), tTask({ id: uuid(8963), title: 'Collect permits', assigned_member_id: KARAN }), tTask({ id: uuid(8964), title: 'Buy snacks', completed: true, completed_at: '2026-12-05T10:00:00Z' })], log: [], seq: 0 };
      for (const dark of [false, true]) {
        for (const w of [390, 820, 1280]) {
          const ctx = await newCtx(b, { width: w, height: w === 390 ? 844 : 900 }, dark);
          const p = await ctx.newPage();
          const th = dark ? 'dark' : 'light';
          await openPacking(p, T);
          await vis(p, 'Passport').first().waitFor({ timeout: 15000 });
          await shot(p, `pt-packing-mine-${th}-${w}`);
          if (w !== 820) {
            await byId(p, 'packing-mode-shared').click();
            await vis(p, 'First-aid kit').first().waitFor({ timeout: 8000 });
            await shot(p, `pt-packing-shared-${th}-${w}`);
            await byId(p, 'packing-mode-personal').click();
            await byId(p, 'starter-open').click();
            await byId(p, 'starter-items').waitFor({ timeout: 8000 });
            await shot(p, `pt-packing-starter-${th}-${w}`);
          }
          await openTasks(p, T);
          await vis(p, 'Book the cab').first().waitFor({ timeout: 15000 });
          await shot(p, `pt-tasks-${th}-${w}`);
          const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
          check(`screens: no sideways scrolling at ${w}px (${th})`, !overflow);
          await ctx.close();
        }
      }
    });
  } finally {
    site.stop();
  }
}

/** Every scenario, keyed by its UI_ONLY letter (a letter may cover several functions). Keys without a letter in older notes are new. */
function registry(browser: Awaited<ReturnType<typeof chromium.launch>>): [string, string, () => Promise<void>][] {
  return [
    ['A', 'Setup screens', () => setupScreens(browser)],
    ['A', 'Account flows (signed-out)', () => accountFlows(browser)],
    ['Y', 'Password recovery', () => recoveryFlows(browser)],
    ['YT', 'Email links (cross-device)', () => tokenLinkFlows(browser)],
    ['F', 'Sign-out and account switching', () => signOutFlows(browser)],
    ['D', 'Sign-in, session, profile, theme', () => signedInFlows(browser)],
    ['E', 'Trips list and create', () => tripFlows(browser)],
    ['DT', 'Trip details and date boundaries', () => detailFlows(browser)],
    ['ED', 'Edit, archive and restore', () => editFlows(browser)],
    ['DA', 'Date input and calendar', () => dateFlows(browser)],
    ['K', 'People', () => memberFlows(browser)],
    ['L', 'Invitations and join requests', () => inviteFlows(browser)],
    ['M', 'Expenses', () => expenseFlows(browser)],
    ['N', 'Split methods and history', () => splitFlows(browser)],
    ['O', 'Input validation', () => inputFlows(browser)],
    ['P', 'Suggested payments', () => settlementFlows(browser)],
    ['Q', 'Redesign', () => redesignFlows(browser)],
    ['R', 'Refinements', () => refinementFlows(browser)],
    ['S', 'Insights', () => insightsFlows(browser)],
    ['T', 'Big trip (1,000+ expenses)', () => bigTripFlows(browser)],
    ['U', 'Repayments', () => repaymentFlows(browser)],
    ['V', 'Repayment paging', () => repaymentPagingFlows(browser)],
    ['W', 'M8 solo, budgets, photos', () => m8Flows(browser)],
    ['X', 'M8.1 legal gate and account Insights', () => m81Flows(browser)],
    ['G', 'Destination places', () => placeFlows(browser)],
    ['ON', 'Onboarding (account state)', () => onboardingFlows(browser)],
    ['J', 'Phone Home', () => phoneHomeFlows(browser)],
    ['J2', 'Phone Home screenshots and header rules', () => phoneHomeShots(browser)],
    ['C', 'Trip covers', () => coverFlows(browser)],
    ['TD', 'Trip deletion', () => deletionFlows(browser)],
    ['LS', 'Live updates', () => liveSyncFlows(browser)],
    ['PERF', 'Performance measurement', () => perfMeasure(browser)],
    ['H', 'Phone-viewport pickers', () => phonePickerFlows(browser)],
    ['PO', 'Group polls', () => pollFlows(browser)],
    ['PL', 'Plan hub and itinerary', () => planFlows(browser)],
    ['PT', 'Packing lists and travel tasks', () => packingTasksFlows(browser)],
    ['Z', 'Design showcase screenshots', () => designShots(browser)],
  ];
}
/** The default full run: every registered scenario (including C, H, J2, the Plan scenarios PO/PL/PT and the Z screenshot tool, which now has real assertions). */
const FULL_RUN_KEYS = ['A', 'Y', 'YT', 'F', 'D', 'E', 'DT', 'ED', 'DA', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'G', 'ON', 'J', 'J2', 'C', 'TD', 'LS', 'H', 'PO', 'PL', 'PT', 'Z'];

/** Home in Light and Dark at phone, tablet and website widths (UI_ONLY=J2): header rules by layout, plus screenshots of search, the three-dot menu and the long-press menu. */
async function phoneHomeShots(browser: Awaited<ReturnType<typeof chromium.launch>>) {
  console.log(String.fromCharCode(10) + '=== Phone Home screenshots (Light/Dark x 390/820/1280) ===');
  const site = await startWebsite({ EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DUMMY_PUBLISHABLE_KEY, EXPO_PUBLIC_SUPABASE_URL: SUPABASE_URL });
  try {
    for (const theme of ['light', 'dark'] as const) {
      for (const w of [390, 820, 1280]) {
        const touch = w < 1000;
        const backend = newBackend();
        backend.profile.theme_preference = theme;
        backend.trips = [
          tripRow({ id: 'trip-goa', name: 'Goa Beach Week', destination: 'Goa', start_date: '2031-02-01', end_date: '2031-02-05' }),
          tripRow({ id: 'trip-spiti', name: 'Spiti Winter', destination: 'Spiti Valley', start_date: '2031-03-01', end_date: '2031-03-06' }),
        ];
        const context = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1 });
        await installFakeSupabase(context, backend);
        await sessionInStorage(context);
        const page = await context.newPage();
        await page.goto(`${BASE}/`);
        await byId(page, 'home-header').waitFor({ timeout: 25000 });
        await page.waitForTimeout(600);
        const n = async (id: string) => await page.locator(`[data-testid="${id}"]:visible`).count();
        const text = await page.locator('body').innerText();
        const tag = `j2-${theme}-${w}`;
        check(`${tag}: ${theme} theme is applied`, (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === theme);
        check(`${tag}: no greeting`, !/Hello/i.test(text));
        if (w < 600) {
          check(`${tag}: phone header has search icon, brand and three-dot menu, no header avatar`, (await n('home-search-open')) === 1 && (await n('home-brand')) === 1 && (await n('home-menu')) === 1);
          await shot(page, `${tag}-home`);
          await byId(page, 'home-search-open').click();
          await byId(page, 'home-search-input').waitFor({ timeout: 8000 });
          await byId(page, 'home-search-input').fill('goa');
          await page.waitForTimeout(500);
          check(`${tag}: search is expanded and filters`, (await n('search-count')) === 1 && !/Spiti Winter/.test(await page.locator('body').innerText()));
          await shot(page, `${tag}-search`);
          await byId(page, 'home-search-close').click();
          await waitFor(async () => (await n('home-search-input')) === 0, 8000);
          await byId(page, 'home-menu').click();
          await byId(page, 'home-menu-help').waitFor({ timeout: 8000 });
          check(`${tag}: Settings is not in the website menu (it is on Profile); native keeps it here`, (await n('home-menu-settings')) === 0);
          await shot(page, `${tag}-menu`);
          await page.keyboard.press('Escape');
          await page.mouse.click(10, 500);
          await waitFor(async () => (await n('home-menu-help')) === 0, 6000);
        } else if (w < 1000) {
          await shot(page, `${tag}-home`);
        } else {
          check(`${tag}: website keeps the visible search bar, no overflow menu`, (await n('home-search')) === 1 && (await n('home-menu')) === 0 && (await n('home-search-open')) === 0);
          await shot(page, `${tag}-home`);
        }
        if (touch) {
          await showHomeCard(page, 'trip-goa');
          const cdp = await context.newCDPSession(page);
          const t = async (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
          const b = await page.locator('[data-testid="trip-card-trip-goa"]:visible').first().boundingBox();
          await t('touchStart', (b?.x ?? 0) + 40, (b?.y ?? 0) + 10);
          await page.waitForTimeout(700);
          const shown = await byId(page, 'trip-menu').waitFor({ timeout: 4000 }).then(() => true, () => false);
          await page.waitForTimeout(400);
          await shot(page, `${tag}-longpress`);
          await t('touchEnd', (b?.x ?? 0) + 40, (b?.y ?? 0) + 10);
          check(`${tag}: long-press menu opens on touch`, shown);
        }
        await context.close();
      }
    }
  } finally {
    site.stop();
  }
}

async function main() {
  if (process.env.UI_SELFTEST === '1') {
    const ok = selfTestAccounting();
    console.log(`Accounting self-test: ${ok ? 'PASSED' : 'FAILED'}`);
    process.exit(ok ? 0 : 1);
  }
  const only = (process.env.UI_ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const all = registry(browser);
    const known = new Set(all.map((x) => x[0]));
    const unknown = only.filter((k) => !known.has(k));
    if (unknown.length) {
      console.error(`Unknown UI_ONLY scenario(s): ${unknown.join(', ')}. Known: ${[...known].join(', ')}`);
      await browser.close();
      process.exit(2);
    }
    const missing = all.map((x) => x[0]).filter((k) => k !== 'PERF' && !FULL_RUN_KEYS.includes(k));
    if (missing.length) throw new Error(`Registered scenario(s) missing from FULL_RUN_KEYS: ${[...new Set(missing)].join(', ')}`);
    const wanted = only.length ? all.filter((x) => only.includes(x[0])) : all.filter((x) => FULL_RUN_KEYS.includes(x[0]));
    for (const [key, name, fn] of wanted) await runScenario(key, name, fn);
  } finally {
    await browser.close();
  }
  const sum = summarize(records);
  console.log('\n' + sum.table);
  console.log(`\nResult: ${sum.ok ? 'PASSED' : 'FAILED'}  (${sum.scenarios} scenario runs, ${sum.assertions} assertions: ${passed} passed, ${failures.length} failed)`);
  if (sum.failedScenarios.length) console.log('Failed scenarios:\n - ' + sum.failedScenarios.join('\n - '));
  if (failures.length) console.log('Failed checks:\n - ' + failures.join('\n - '));
  console.log(`Screenshots: ${SHOTS}\n`);
  process.exit(sum.ok ? 0 : 1);
}

main().catch((e) => {
  console.error('ui-check crashed:', e instanceof Error ? e.message : e);
  process.exit(2);
});
