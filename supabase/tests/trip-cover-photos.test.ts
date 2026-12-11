import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { SUPABASE_STAND_IN, migrationFiles, newDatabase, readMigration } from './harness';
import { outcome, plan } from './plan-fixture';

/** Migration #27 (private trip covers) and #28 (general invitation links always last 7 days). */
const uuid = () => crypto.randomUUID();
const hoursFromNow = async (db: { query: (s: string, a?: unknown[]) => Promise<{ rows: any[] }> }, ts: string) =>
  Number((await db.query(`select extract(epoch from ($1::timestamptz - now())) / 3600 as h`, [ts])).rows[0].h);

describe('migration #27: trip cover photos', () => {
  it('creates a private, JPEG-only, 1 MB bucket and no public access', async () => {
    const { db } = await plan();
    const b = (await db.query<any>(`select public, file_size_limit, allowed_mime_types from storage.buckets where id='trip-covers'`)).rows[0];
    expect(b.public).toBe(false);
    expect(Number(b.file_size_limit)).toBe(1048576);
    expect(b.allowed_mime_types).toEqual(['image/jpeg']);
    const pols = (await db.query<any>(`select policyname, cmd, roles::text from pg_policies where schemaname='storage' and policyname like 'trip_covers_%' order by 1`)).rows;
    expect(pols.map((p) => [p.policyname, p.cmd])).toEqual([['trip_covers_delete_admin', 'DELETE'], ['trip_covers_delete_cleanup', 'DELETE'], ['trip_covers_insert_admin', 'INSERT'], ['trip_covers_select_cleanup', 'SELECT'], ['trip_covers_select_member', 'SELECT']]); // the two *_cleanup policies come from #30 (exact listed paths only)
    expect(pols.every((p) => !/anon|public/.test(p.roles) || /authenticated/.test(p.roles))).toBe(true);
  });

  it('only an active administrator of an active trip may upload, inside that trip\'s own folder', async () => {
    const w = await plan();
    const put = (who: string, path: string) => (async () => { await w.users.asUser(who); try { return await outcome(w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [path])); } finally { await w.users.asAdmin(); } })();
    const mine = `${w.trip}/${uuid()}.jpg`;
    expect(await put(w.asha, mine)).toBe('ok');
    expect(await put(w.ravi, `${w.trip}/${uuid()}.jpg`)).toMatch(/row-level security/); // member, not admin
    expect(await put(w.sam, `${w.trip}/${uuid()}.jpg`)).toMatch(/row-level security/); // stranger
    expect(await put(w.lena, `${w.trip}/${uuid()}.jpg`)).toMatch(/row-level security/); // left
    expect(await put(w.omar, `${w.trip}/${uuid()}.jpg`)).toMatch(/row-level security/); // removed
    expect(await put(w.asha, `${w.archived}/${uuid()}.jpg`)).toMatch(/row-level security/); // archived trip
    // an admin of one trip cannot write into another trip's folder
    const stranger = await w.users.signUp('x@example.com', 'X');
    expect(await put(stranger, `${w.trip}/${uuid()}.jpg`)).toMatch(/row-level security/);
    // shape: no extension trick, no nested folders, no other trip id
    for (const bad of [`${w.trip}/${uuid()}.png`, `${w.trip}/x/${uuid()}.jpg`, `${w.trip}/not-a-uuid.jpg`, `${uuid()}/${uuid()}.jpg`, `${w.trip}/${uuid()}.jpg.exe`]) {
      expect(await put(w.asha, bad), bad).toMatch(/row-level security/);
    }
  });

  it('a trip folder holds at most four cover files (an administrator cannot fill the storage)', async () => {
    const w = await plan();
    const put = async () => { await w.users.asUser(w.asha); try { return await outcome(w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${w.trip}/${uuid()}.jpg`])); } finally { await w.users.asAdmin(); } };
    for (let i = 0; i < 4; i++) expect(await put()).toBe('ok');
    expect(await put()).toMatch(/row-level security/);
  });

  it('every active member (and nobody else) may read; objects can never be updated', async () => {
    const w = await plan();
    const path = `${w.trip}/${uuid()}.jpg`;
    await w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [path]);
    const sees = async (who: string) => { await w.users.asUser(who); try { return (await w.db.query(`select 1 from storage.objects where bucket_id='trip-covers' and name=$1`, [path])).rows.length; } finally { await w.users.asAdmin(); } };
    expect(await sees(w.asha)).toBe(1);
    expect(await sees(w.ravi)).toBe(1);
    expect(await sees(w.kim)).toBe(1);
    expect(await sees(w.sam)).toBe(0);
    expect(await sees(w.lena)).toBe(0);
    expect(await sees(w.omar)).toBe(0);
    await w.users.asUser(w.asha);
    const upd = await w.db.query(`update storage.objects set name = name where bucket_id='trip-covers' and name=$1`, [path]);
    expect(upd.affectedRows).toBe(0);
    await w.users.asAdmin();
    // archived trips stay viewable by their members
    const old = `${w.archived}/${uuid()}.jpg`;
    await w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [old]);
    await w.users.asUser(w.ravi);
    expect((await w.db.query(`select 1 from storage.objects where name=$1`, [old])).rows).toHaveLength(1);
  });

  it('only an active administrator may delete, and not on an archived trip', async () => {
    const w = await plan();
    const path = `${w.trip}/${uuid()}.jpg`;
    const arch = `${w.archived}/${uuid()}.jpg`;
    await w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1), ('trip-covers', $2)`, [path, arch]);
    const del = async (who: string, p: string) => { await w.users.asUser(who); try { return (await w.db.query(`delete from storage.objects where bucket_id='trip-covers' and name=$1`, [p])).affectedRows; } finally { await w.users.asAdmin(); } };
    expect(await del(w.ravi, path)).toBe(0);
    expect(await del(w.sam, path)).toBe(0);
    expect(await del(w.asha, arch)).toBe(0);
    expect(await del(w.asha, path)).toBe(1);
  });

  it('set_trip_cover_photo: administrator only, own folder only, file must exist, returns the previous path, clears with null', async () => {
    const w = await plan();
    const a = `${w.trip}/${uuid()}.jpg`;
    const b = `${w.trip}/${uuid()}.jpg`;
    await w.db.query(`insert into storage.objects (bucket_id, name) values ('trip-covers', $1), ('trip-covers', $2), ('trip-covers', $3)`, [a, b, `${w.other}/${uuid()}.jpg`]);
    const call = async (who: string, trip: string, path: string | null) => { await w.users.asUser(who); try { return await w.db.query<any>(`select * from public.set_trip_cover_photo($1, $2)`, [trip, path]); } finally { await w.users.asAdmin(); } };
    expect((await call(w.asha, w.trip, a)).rows[0]).toEqual({ previous_path: null, cover_image_path: a });
    expect((await call(w.asha, w.trip, b)).rows[0]).toEqual({ previous_path: a, cover_image_path: b });
    expect(await outcome(call(w.ravi, w.trip, a))).toMatch(/not_admin/);
    expect(await outcome(call(w.sam, w.trip, a))).toMatch(/trip_not_found/);
    expect(await outcome(call(w.lena, w.trip, a))).toMatch(/trip_not_found/);
    expect(await outcome(call(w.asha, w.archived, null))).toMatch(/trip_archived/);
    expect(await outcome(call(w.asha, w.trip, `${w.other}/${uuid()}.jpg`))).toMatch(/invalid_cover_path/); // another trip's folder
    expect(await outcome(call(w.asha, w.trip, `${w.trip}/${uuid()}.jpg`))).toMatch(/cover_not_uploaded/); // well-formed but no such file
    expect(await outcome(call(w.asha, w.trip, 'nonsense'))).toMatch(/invalid_cover_path/);
    expect((await call(w.asha, w.trip, null)).rows[0]).toEqual({ previous_path: b, cover_image_path: null });
    expect((await w.db.query<any>(`select cover_image_path from public.trips where id=$1`, [w.trip])).rows[0].cover_image_path).toBeNull();
  });

  it('clients cannot write the column directly, and the table check refuses a foreign path even for the owner role', async () => {
    const w = await plan();
    await w.users.asUser(w.asha);
    expect(await outcome(w.db.query(`update public.trips set cover_image_path = 'x' where id = $1`, [w.trip]))).toMatch(/permission denied/);
    await w.users.asAdmin();
    expect(await outcome(w.db.query(`update public.trips set cover_image_path = $2 where id = $1`, [w.trip, `${w.other}/${uuid()}.jpg`]))).toMatch(/trips_cover_image_path_own_folder/);
  });

  it('anonymous callers have no access to the function or the helpers', async () => {
    const w = await plan();
    await w.users.asAnon();
    for (const sql of [`select * from public.set_trip_cover_photo('${w.trip}', null)`, `select public.trip_cover_can_read('${w.trip}')`, `select public.trip_cover_can_write('${w.trip}')`, `select public.trip_cover_can_upload('${w.trip}')`]) {
      expect(await outcome(w.db.query(sql))).toMatch(/permission denied/);
    }
  });
});

describe('migration #28: general invitation links last 7 days; claim links are separate', () => {
  const create = async (w: Awaited<ReturnType<typeof plan>>, who: string, trip: string, claim: string | null, hours: unknown) => {
    await w.users.asUser(who);
    try { return await w.db.query<any>(`select * from public.create_invite($1, $2, $3::int)`, [trip, claim, hours]); } finally { await w.users.asAdmin(); }
  };

  it('the general link is always 7 days, whatever the caller sends', async () => {
    const w = await plan();
    for (const hours of [1, 9999]) {
      await w.db.query(`delete from public.trip_invites where trip_id = $1`, [w.trip]);
      const r = (await create(w, w.asha, w.trip, null, hours)).rows[0];
      expect(Math.round(await hoursFromNow(w.db, r.expires_at)), String(hours)).toBe(168);
    }
    for (const hours of [null, -5]) {
      await w.db.query(`delete from public.trip_invites where trip_id = $1`, [w.trip]);
      const r = (await create(w, w.asha, w.trip, null, hours)).rows[0];
      expect(Math.round(await hoursFromNow(w.db, r.expires_at)), String(hours)).toBe(168);
    }
  }, 60_000);

  it('the default call (no duration) is also 7 days', async () => {
    const w = await plan();
    await w.users.asUser(w.asha);
    const r = (await w.db.query<any>(`select * from public.create_invite($1)`, [w.trip])).rows[0];
    expect(Math.round(await hoursFromNow(w.db, r.expires_at))).toBe(168);
  });

  it('keeps the existing rules: administrators only, one valid link at a time, a replacement after expiry or revoke', async () => {
    const w = await plan();
    expect(await outcome(create(w, w.ravi, w.trip, null, 168))).toMatch(/not_admin/);
    await create(w, w.asha, w.trip, null, 168);
    expect(await outcome(create(w, w.asha, w.trip, null, 168))).toMatch(/invite_exists/);
    await w.db.query(`update public.trip_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where trip_id = $1`, [w.trip]);
    const again = (await create(w, w.asha, w.trip, null, 1)).rows[0];
    expect(Math.round(await hoursFromNow(w.db, again.expires_at))).toBe(168);
  });

  it('does not modify invitations that already exist', async () => {
    const w = await plan();
    const old = (await w.db.query<any>(`select id from public.trip_invites limit 1`)).rows;
    expect(old).toHaveLength(0); // fresh database: nothing to modify; the migration contains no UPDATE of trip_invites
    const sql = (await import('node:fs')).readFileSync(new URL('../migrations/20261211110000_invite_fixed_expiry.sql', import.meta.url), 'utf8');
    expect(/\bupdate\s+public\.trip_invites\b/i.test(sql.replace(/--.*$/gm, '').split('create or replace function')[0] ?? '')).toBe(false);
  });

  it('a guest claim link keeps its own validated duration and rules', async () => {
    const w = await plan();
    const r = (await create(w, w.asha, w.trip, w.m.guest, 24)).rows[0];
    expect(Math.round(await hoursFromNow(w.db, r.expires_at))).toBe(24);
    expect(await outcome(create(w, w.asha, w.trip, w.m.guest, 0))).toMatch(/invalid_request/);
    expect(await outcome(create(w, w.asha, w.trip, w.m.guest, 721))).toMatch(/invalid_request/);
    expect(await outcome(create(w, w.asha, w.trip, w.m.ravi, 24))).toMatch(/not_a_guest/);
  });
});

describe('the apply package for #27, #28, #29 and #30 (supabase/apply, outside the migrations folder): six numbered steps', () => {
  const read = (f: string) => readFileSync(new URL(`../apply/${f}`, import.meta.url), 'utf8');
  const PRE = read('M27_M30_1_PREFLIGHT_READONLY.sql');
  const RUN27 = read('M27_2_RUN_ONCE.sql');
  const RUN28 = read('M28_3_RUN_ONCE.sql');
  const RUN29 = read('M29_4_RUN_ONCE.sql');
  const RUN30 = read('M30_5_RUN_ONCE.sql');
  const VERIFY = read('M27_M30_6_VERIFY_READONLY.sql');
  const q = async (db: { query: (s: string) => Promise<{ rows: any[] }> }, sql: string) => (await db.query(sql)).rows;
  const state26 = async () => {
    const db = new PGlite();
    await db.exec(SUPABASE_STAND_IN);
    for (const f of migrationFiles().filter((x) => x < '20261211')) await db.exec(readMigration(f));
    return db;
  };

  it('step 1 says READY on the #26 state; steps 2, 3, 4 and 5 apply #27, #28, #29 and #30; step 6 says ALL GOOD; the result equals a clean install of #1-#30', async () => {
    const db = await state26();
    const pre = await q(db, PRE);
    expect(pre.filter((r) => r.ok === false)).toEqual([]);
    expect(pre.at(-1).check_name).toMatch(/^READY/);
    await db.exec(RUN27);
    expect(await q(db, `select to_regprocedure('public.set_trip_cover_photo(uuid, text)') is not null as a, position('ALWAYS valid for 7 days' in pg_get_functiondef('public.create_invite(uuid, uuid, integer)'::regprocedure)) = 0 as b`)).toEqual([{ a: true, b: true }]); // #27 in, #28 not yet
    await db.exec(RUN28);
    expect((await q(db, `select to_regclass('public.rate_limit_counters') is null as n`))[0].n).toBe(true); // #29 not yet
    await db.exec(RUN29);
    expect((await q(db, `select to_regprocedure('public.delete_trip(uuid, text)') is null as n`))[0].n).toBe(true); // #30 not yet
    await db.exec(RUN30);
    const post = await q(db, VERIFY);
    expect(post.filter((r) => r.ok === false)).toEqual([]);
    expect(post.at(-2).check_name).toBe('ALL GOOD');
    expect((await q(db, PRE)).at(-1).check_name).toMatch(/^NOT READY/);
    const clean = await newDatabase({ rateLimits: true });
    const sql = `select proname, pg_get_function_identity_arguments(oid) a, prosecdef, proacl::text, md5(pg_get_functiondef(oid)) b from pg_proc where pronamespace='public'::regnamespace order by 1,2`;
    expect(await q(db, sql)).toEqual(await q(clean, sql));
    const trig = `select c.relname t, g.tgname n from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace='public'::regnamespace and not g.tgisinternal order by 1,2`;
    expect(await q(db, trig)).toEqual(await q(clean, trig));
    const pol = `select schemaname, tablename, policyname, permissive, roles::text r, cmd, qual, with_check from pg_policies order by 1,2,3`;
    expect(await q(db, pol)).toEqual(await q(clean, pol));
  }, 180_000);

  it('each step refuses a second run, and each later step refuses to run before the earlier one, rolling back completely', async () => {
    const db = await state26();
    await expect(db.exec(RUN28)).rejects.toThrow(/#27 has not been applied/);
    await db.exec('rollback');
    await expect(db.exec(RUN29)).rejects.toThrow(/#27 has not been applied/);
    await db.exec('rollback');
    await db.exec(RUN27);
    await expect(db.exec(RUN27)).rejects.toThrow(/already applied/);
    await db.exec('rollback');
    await expect(db.exec(RUN29)).rejects.toThrow(/#28 has not been applied/);
    await db.exec('rollback');
    await expect(db.exec(RUN30)).rejects.toThrow(/#28 has not been applied/);
    await db.exec('rollback');
    await db.exec(RUN28);
    await expect(db.exec(RUN28)).rejects.toThrow(/already applied/);
    await db.exec('rollback');
    await db.exec(RUN29);
    await expect(db.exec(RUN29)).rejects.toThrow(/already applied/);
    await db.exec('rollback');
    await db.exec(RUN30);
    await expect(db.exec(RUN30)).rejects.toThrow(/already applied/);
    await db.exec('rollback');
    const done = await newDatabase(); // already has #27-#29
    await expect(done.exec(RUN27)).rejects.toThrow(/ABORTED/);
    await done.exec('rollback');
  }, 180_000);

  it('each RUN ONCE file contains its migration source verbatim (byte for byte, LF line endings), and nothing but a guard around it', () => {
    const pairs: [string, string][] = [[RUN27, '20261211100000_trip_cover_photos.sql'], [RUN28, '20261211110000_invite_fixed_expiry.sql'], [RUN29, '20261211120000_rate_limits_and_upload_quotas.sql'], [RUN30, '20261211130000_trip_deletion.sql']];
    for (const [pkg, file] of pairs) {
      const src = readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      expect(pkg.includes(src), file).toBe(true);
      expect(pkg.startsWith('-- ====='), file).toBe(true);
      expect(pkg.trimEnd().endsWith('commit;'), file).toBe(true);
      expect(pkg.indexOf('begin;')).toBeLessThan(pkg.indexOf(src.slice(0, 60)));
    }
  });

  it('the read-only scripts change nothing, and no step contains a destructive statement', async () => {
    const db = await state26();
    const snap = async () => (await q(db, `select (select count(*) from pg_proc) p, (select count(*) from pg_policies) o, (select count(*) from storage.buckets) b`))[0];
    const before = await snap();
    await q(db, PRE);
    expect(await snap()).toEqual(before);
    for (const sql of [PRE, RUN27, RUN28, RUN29, RUN30, VERIFY]) {
      // (create_invite's own body deletes an expired link's vault secret, as before; #29 deletes only an account's own expired counters; #30's delete_trip deletes the one trip it is asked to, which is its purpose)
      expect(/\b(drop\s+(table|schema|column|function|type|index)|truncate)\b/i.test(sql.replace(/--.*$/gm, ''))).toBe(false);
    }
    expect(/\b(insert|update|delete|create|alter|drop)\b/i.test(PRE.replace(/--.*$/gm, '').replace(/'[^']*'/g, ''))).toBe(false);
    expect(/\b(insert|update|delete|create|alter|drop)\b/i.test(VERIFY.replace(/--.*$/gm, '').replace(/'[^']*'/g, ''))).toBe(false);
  }, 180_000);
});
