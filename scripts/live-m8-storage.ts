/**
 * OPT-IN live verification of the M8 profile-photo Storage rules with ORDINARY signed-in clients. NOT run by anyone yet, and never run
 * against live Supabase by the assistant. It exercises the real Storage service (bucket MIME and size limits, row-level-security on
 * storage.objects, signed links), which the local database tests cannot.
 *
 * Accounts (three ISOLATED accounts made for this check, NOT the A/B/C accounts, which share many historical trips):
 *   OWNER     owns the photo.
 *   PEER      shares EXACTLY ONE controlled trip with OWNER (a fresh trip named "ZZ M8 Photo ...").
 *   STRANGER  shares no trip with OWNER.
 *
 * Modes
 *   preflight        READ-ONLY. Key shape, three different accounts, sharing arrangement (exactly one shared trip, none for the stranger).
 *   run              WRITES one tiny JPEG into OWNER's own folder of the avatars bucket, then probes (all probes are refusals expected):
 *                    peer may sign a link, stranger may not; a signed link works before it expires and fails after it (checked BEFORE any
 *                    removal, with caching disabled); cross-account upload and delete are refused; a PNG and an oversized JPEG are refused.
 *                    Needs M8_LIVE_WRITES=yes AND M8_CONFIRM_TRIP_ID equal to M8_TEST_TRIP_ID (the shared trip).
 *   after-leave      READ-ONLY, after YOU remove PEER from the shared trip in the app: PEER can no longer sign a link for the photo, OWNER still can.
 *                    Needs M8S_PHOTO_PATH (printed by "run").
 *
 * Safety: publishable key only; ordinary signed-in clients; the only object ever written is one tiny file in OWNER's own folder; nothing is
 * deleted unless you set M8_STORAGE_REMOVE=yes, and then only OWNER's own object that this run created; no service role; passwords from
 * environment variables only (hidden prompts) and never printed.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { assertDistinctAccounts } from './live-m8-judge';
import { TINY_JPEG_BASE64, expiryVerdict, oversizedJpeg, ownPath, sharedTripVerdict, wasRefused } from './live-m8-storage-judge';

const env = process.env;
const need = (n: string): string => {
  const v = env[n];
  if (!v) throw new Error(`Missing environment variable ${n}`);
  return v;
};
function assertPublishable(key: string) {
  if (key.startsWith('sb_secret_')) throw new Error('Refused: a secret key was given');
  if (key.split('.').length === 3) throw new Error('Refused: a JWT-style key was given (legacy anon and service_role keys are not accepted)');
  if (!key.startsWith('sb_publishable_')) throw new Error('Refused: the key must be a publishable key (sb_publishable_...)');
}
type Who = 'OWNER' | 'PEER' | 'STRANGER';
interface Session {
  client: SupabaseClient;
  userId: string;
}
async function signIn(url: string, key: string, who: Who): Promise<Session> {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: need(`M8S_${who}_EMAIL`), password: need(`M8S_${who}_PASSWORD`) });
  if (error || !data.user) throw new Error(`Sign-in failed for ${who}`);
  return { client, userId: data.user.id };
}
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  [${detail}]` : ''}`);
};
const tripIds = async (s: Session): Promise<string[]> => {
  const { data, error } = await s.client.from('trips').select('id');
  if (error) throw new Error(`Could not read ${s.userId.slice(0, 4)}... trips (${error.message})`);
  if (!Array.isArray(data)) throw new Error('The trips answer is not a list');
  return data.map((r) => String((r as { id: unknown }).id));
};

async function prepare() {
  const url = need('M8_SUPABASE_URL');
  const key = need('M8_PUBLISHABLE_KEY');
  assertPublishable(key);
  const trip = need('M8_TEST_TRIP_ID');
  const owner = await signIn(url, key, 'OWNER');
  const peer = await signIn(url, key, 'PEER');
  const stranger = await signIn(url, key, 'STRANGER');
  assertDistinctAccounts({ A: owner.userId, B: peer.userId, C: stranger.userId });
  const [o, p, s] = [await tripIds(owner), await tripIds(peer), await tripIds(stranger)];
  const why = sharedTripVerdict(o, p, s);
  if (why) throw new Error(`Refused: ${why}`);
  if (!o.includes(trip) || !p.includes(trip)) throw new Error('Refused: M8_TEST_TRIP_ID must be the one trip that OWNER and PEER share');
  const t = await owner.client.from('trips').select('name').eq('id', trip).maybeSingle();
  if (t.error || !t.data || !/^ZZ M8 Photo\b/.test(String((t.data as { name: string }).name))) throw new Error('Refused: the shared trip name must start with "ZZ M8 Photo"');
  return { url, key, trip, owner, peer, stranger };
}

async function run() {
  if (env.M8_LIVE_WRITES !== 'yes') throw new Error('This run WRITES one small object. Set M8_LIVE_WRITES=yes to allow it.');
  if (env.M8_CONFIRM_TRIP_ID !== env.M8_TEST_TRIP_ID) throw new Error('Refused: M8_CONFIRM_TRIP_ID must equal M8_TEST_TRIP_ID');
  const p = await prepare();
  const bucket = (s: Session) => s.client.storage.from('avatars');
  const jpeg = Buffer.from(TINY_JPEG_BASE64, 'base64');
  const path = ownPath(p.owner.userId, crypto.randomUUID());

  const up = await bucket(p.owner).upload(path, jpeg, { contentType: 'image/jpeg', upsert: false });
  check('owner can upload a small JPEG into their own folder', !up.error, up.error?.message);
  if (up.error) throw new Error('Cannot continue without the test object');

  // signed links: authorization is tested by creating the link, not by looking at a picture
  const ownerLink = await bucket(p.owner).createSignedUrl(path, 3600);
  check('owner can create a signed link (control)', !ownerLink.error && !!ownerLink.data?.signedUrl, ownerLink.error?.message);
  const peerLink = await bucket(p.peer).createSignedUrl(path, 3600);
  check('a person sharing the one active trip CAN create a signed link', !peerLink.error && !!peerLink.data?.signedUrl, peerLink.error?.message);
  const strangerLink = await bucket(p.stranger).createSignedUrl(path, 3600);
  check('a person sharing no trip CANNOT create a signed link', !!strangerLink.error || !strangerLink.data?.signedUrl);

  // expiry: a 5 second link, fetched without caching, BEFORE anything is removed or replaced
  const short = await bucket(p.owner).createSignedUrl(path, 5);
  if (short.error || !short.data?.signedUrl) throw new Error('Could not create the short-lived link');
  const before = (await fetch(short.data.signedUrl, { cache: 'no-store' })).status;
  await new Promise((r) => setTimeout(r, 8000));
  const after = (await fetch(short.data.signedUrl, { cache: 'no-store' })).status;
  const v = expiryVerdict(before, after);
  check('a signed link works before it expires', v.workedBefore, `status ${before}`);
  check('the same link fails after it expires (no cached copy)', v.deadAfter, `status ${after}`);

  // cross-account writes and deletes are refused
  const foreign = ownPath(p.owner.userId, crypto.randomUUID());
  check('a stranger cannot upload into the owner\'s folder', wasRefused(await bucket(p.stranger).upload(foreign, jpeg, { contentType: 'image/jpeg' })));
  check('a trip member cannot upload into the owner\'s folder', wasRefused(await bucket(p.peer).upload(foreign, jpeg, { contentType: 'image/jpeg' })));
  check('a stranger cannot delete the owner\'s photo', wasRefused(await bucket(p.stranger).remove([path]), 'remove'));
  check('a trip member cannot delete the owner\'s photo', wasRefused(await bucket(p.peer).remove([path]), 'remove'));
  const still = await bucket(p.owner).download(path);
  check('the owner\'s photo is still there after those attempts', !still.error && !!still.data, still.error?.message);

  // the real bucket limits (in the person's OWN folder, so only the type and size rules are being tested)
  const png = await bucket(p.peer).upload(ownPath(p.peer.userId, crypto.randomUUID()), jpeg, { contentType: 'image/png' });
  check('a PNG is refused by the bucket (type not allowed)', wasRefused(png), png.error?.message);
  const big = await bucket(p.peer).upload(ownPath(p.peer.userId, crypto.randomUUID()), oversizedJpeg(), { contentType: 'image/jpeg' });
  check('a JPEG over 512 KB is refused by the bucket (too large)', wasRefused(big), big.error?.message);
  const okOwnFolder = await bucket(p.peer).upload(ownPath(p.peer.userId, crypto.randomUUID()), jpeg, { contentType: 'image/jpeg' });
  console.log(`INFO  the peer's own tiny JPEG upload ${okOwnFolder.error ? 'was refused' : 'succeeded (expected); a small file now sits in the peer\'s own folder and can be removed in the app'}`);

  console.log(`\nM8S_PHOTO_PATH for the after-leave step: ${path}`);
  if (env.M8_STORAGE_REMOVE === 'yes') {
    const rm = await bucket(p.owner).remove([path]);
    check('owner removed their own test object (M8_STORAGE_REMOVE=yes)', !rm.error && Array.isArray(rm.data) && rm.data.length === 1, rm.error?.message);
  } else console.log('Nothing was deleted. Remove the object yourself later (Profile > Remove photo, or Storage dashboard), after the after-leave step.');
  console.log(`\n${failures === 0 ? 'Storage run passed.' : `Storage run: ${failures} check(s) failed.`}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

async function afterLeave() {
  const path = need('M8S_PHOTO_PATH');
  const p = await prepareReadOnlyAfterLeave();
  const bucket = (s: Session) => s.client.storage.from('avatars');
  const peerLink = await bucket(p.peer).createSignedUrl(path, 60);
  check('after leaving the trip, the former member can no longer create a signed link', !!peerLink.error || !peerLink.data?.signedUrl);
  const ownerLink = await bucket(p.owner).createSignedUrl(path, 60);
  check('the owner still can (control, so the refusal above is about access, not a missing file)', !ownerLink.error && !!ownerLink.data?.signedUrl, ownerLink.error?.message);
  console.log('NOTE  a link the former member copied earlier keeps working until its own expiry (at most one hour). That is accepted.');
  process.exitCode = failures === 0 ? 0 : 1;
}
async function prepareReadOnlyAfterLeave() {
  const url = need('M8_SUPABASE_URL');
  const key = need('M8_PUBLISHABLE_KEY');
  assertPublishable(key);
  const owner = await signIn(url, key, 'OWNER');
  const peer = await signIn(url, key, 'PEER');
  assertDistinctAccounts({ A: owner.userId, B: peer.userId, C: 'n/a' });
  const [o, p] = [await tripIds(owner), await tripIds(peer)];
  if (o.some((t) => p.includes(t))) throw new Error('Refused: OWNER and PEER still share a trip; remove PEER from the shared trip first');
  return { owner, peer };
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'preflight') {
    const p = await prepare();
    console.log(`PASS  preflight: three different accounts; OWNER and PEER share exactly one trip ("ZZ M8 Photo"); STRANGER shares none. Trip ends ...${p.trip.slice(-6)}. Nothing was written.`);
  } else if (mode === 'run') await run();
  else if (mode === 'after-leave') await afterLeave();
  else throw new Error('Usage: live-m8-storage.ts preflight | run | after-leave');
}
main().catch((e) => {
  console.error(`Stopped: ${e instanceof Error ? e.message : 'unknown error'}`);
  process.exitCode = 2;
});
