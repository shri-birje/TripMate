import { describe, expect, it } from 'vitest';
import { plan, outcome } from './plan-fixture';

/** Migration #29: per-account rate limits on creating things, and photo-upload quotas. */
const uuid = () => crypto.randomUUID();
const makeTrip = (w: Awaited<ReturnType<typeof plan>>, name: string) => w.db.query(`select id from public.create_trip($1, 'Goa', '2026-12-27', '2026-12-30')`, [name]);
const asUser = async <T>(w: Awaited<ReturnType<typeof plan>>, who: string, f: () => Promise<T>): Promise<T> => { await w.users.asUser(who); try { return await f(); } finally { await w.users.asAdmin(); } };

describe('migration #29: rate limits', () => {
  it('stops an account that creates trips too fast with SQLSTATE PT429 (HTTP 429) and a retry hint, and leaves other accounts alone', async () => {
    const w = await plan({ rateLimits: true }); // asha already created 3 trips
    await w.users.asUser(w.asha);
    for (let i = 0; i < 12; i++) await makeTrip(w, `T${i}`); // 15 in the hour
    let err: any = null;
    try { await makeTrip(w, 'one too many'); } catch (e) { err = e; }
    expect(err?.message).toContain('rate_limited');
    expect(err?.code).toBe('PT429');
    expect(String(err?.hint ?? '')).toMatch(/^retry_after=\d+$/);
    // a different account is unaffected
    await w.users.asAdmin();
    await w.users.asUser(w.ravi);
    expect(await outcome(makeTrip(w, 'Ravi trip'))).toBe('ok');
    await w.users.asAdmin();
    // the refused trip was not created
    const n = (await w.db.query<{ n: number }>(`select count(*)::int n from public.trips where name='one too many'`)).rows[0]!.n;
    expect(n).toBe(0);
  });

  it('allowance returns in the next window', async () => {
    const w = await plan({ rateLimits: true });
    await w.users.asUser(w.asha);
    for (let i = 0; i < 12; i++) await makeTrip(w, `T${i}`);
    expect(await outcome(makeTrip(w, 'x'))).toMatch(/rate_limited/);
    await w.users.asAdmin();
    await w.db.query(`update public.rate_limit_counters set window_start = window_start - interval '2 hours'`); // time passes
    await w.users.asUser(w.asha);
    expect(await outcome(makeTrip(w, 'again'))).toBe('ok');
  });

  it('a request that fails is not counted: invalid attempts never use up the allowance', async () => {
    const w = await plan({ rateLimits: true });
    await w.users.asUser(w.asha);
    for (let i = 0; i < 40; i++) await outcome(w.db.query(`select id from public.create_trip('', 'Goa', '2026-12-30', '2026-12-27')`)); // invalid every time
    await w.users.asAdmin();
    const counted = (await w.db.query<{ h: number }>(`select coalesce(sum(hits),0)::int h from public.rate_limit_counters where op = 'create_trip' and user_id = $1`, [w.asha])).rows[0]!.h;
    expect(counted).toBe(3); // only the three real trips made by the fixture
  });

  it('the counters and the internal functions are not reachable by the app', async () => {
    const w = await plan({ rateLimits: true });
    await w.users.asUser(w.asha);
    expect(await outcome(w.db.query(`select * from public.rate_limit_counters`))).toMatch(/permission denied/i);
    expect(await outcome(w.db.query(`select public.rate_limit_hit('x', 1, 60)`))).toMatch(/permission denied/i);
    expect(await outcome(w.db.query(`select public.rate_limit_take('x', 1, 60)`))).toMatch(/permission denied/i);
    expect(await outcome(w.db.query(`update public.rate_limit_counters set hits = 0`))).toMatch(/permission denied/i);
    await w.users.asAdmin();
    const anon = await w.db.query<{ ok: boolean }>(`select has_table_privilege('anon', 'public.rate_limit_counters', 'select') ok`);
    expect(anon.rows[0]!.ok).toBe(false);
  });

  it('the limits cover every place new rows are created', async () => {
    const { db } = await plan({ rateLimits: true });
    const r = await db.query<{ t: string }>(`select distinct c.relname t from pg_trigger g join pg_class c on c.oid = g.tgrelid where g.tgname like 'rl\\_%'`);
    expect(r.rows.map((x) => x.t).sort()).toEqual(['expenses', 'personal_packing_items', 'repayments', 'shared_packing_items', 'trip_activities', 'trip_invites', 'trip_join_requests', 'trip_members', 'trip_poll_votes', 'trip_polls', 'trip_tasks', 'trips']);
  });
});

describe('migration #29: photo upload quotas', () => {
  const put = (w: Awaited<ReturnType<typeof plan>>, who: string, bucket: string, path: string) => asUser(w, who, () => outcome(w.db.query(`insert into storage.objects (bucket_id, name) values ($1, $2)`, [bucket, path])));

  it('avatars: at most 8 files in a person\'s folder', async () => {
    const w = await plan({ rateLimits: true });
    for (let i = 0; i < 8; i++) expect(await put(w, w.asha, 'avatars', `${w.asha}/${uuid()}.jpg`)).toBe('ok');
    expect(await put(w, w.asha, 'avatars', `${w.asha}/${uuid()}.jpg`)).toMatch(/row-level security/);
    // someone else's folder is still refused by the original policy, and another person has their own allowance
    expect(await put(w, w.ravi, 'avatars', `${w.asha}/${uuid()}.jpg`)).toMatch(/row-level security/);
    expect(await put(w, w.ravi, 'avatars', `${w.ravi}/${uuid()}.jpg`)).toBe('ok');
  });

  it('uploads are limited to 20 an hour per account and bucket', async () => {
    const w = await plan({ rateLimits: true });
    let ok = 0;
    for (let i = 0; i < 24; i++) {
      // delete as we go so the folder quota is not what stops us
      const p = `${w.asha}/${uuid()}.jpg`;
      if ((await put(w, w.asha, 'avatars', p)) === 'ok') { ok++; await w.db.query(`delete from storage.objects where name = $1`, [p]); }
    }
    expect(ok).toBe(20);
  });

  it('covers: at most 24 cover files across the trips a person administers', async () => {
    const w = await plan({ rateLimits: true });
    await w.users.asUser(w.asha);
    const trips: string[] = [];
    for (let i = 0; i < 6; i++) trips.push((await makeTrip(w, `C${i}`)).rows[0]!.id as string);
    await w.users.asAdmin();
    const all = [w.trip, w.other, ...trips]; // 8 active trips
    let n = 0;
    for (const t of all) for (let i = 0; i < 3 && n < 24; i++, n++) await w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${t}/${uuid()}.jpg`]);
    expect(n).toBe(24);
    expect(await put(w, w.asha, 'trip-covers', `${trips[5]}/${uuid()}.jpg`)).toMatch(/row-level security/);
  });

  it('the policy is restrictive (it can only narrow access) and cannot be used by signed-out visitors', async () => {
    const { db } = await plan({ rateLimits: true });
    const p = (await db.query<{ permissive: string; roles: string; cmd: string }>(`select permissive, roles::text, cmd from pg_policies where schemaname='storage' and policyname='storage_upload_limits'`)).rows[0]!;
    expect(p.permissive).toBe('RESTRICTIVE');
    expect(p.cmd).toBe('INSERT');
    expect(p.roles).toContain('authenticated');
    expect(p.roles).not.toMatch(/anon|public/);
    const anonExec = (await db.query<{ ok: boolean }>(`select has_function_privilege('anon', 'public.upload_within_limits(text,text)', 'execute') ok`)).rows[0]!.ok;
    expect(anonExec).toBe(false);
  });
});
