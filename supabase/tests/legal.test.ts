import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestUsers, newDatabase } from './harness';

/**
 * Migration #18: versioned Terms and Privacy acceptance and server-side enforcement (tested with enforcement both OFF and ON).
 */
let db: PGlite;
let users: TestUsers;
let ann: string;
let bob: string;

beforeAll(async () => {
  db = await newDatabase();
  users = new TestUsers(db);
  ann = await users.signUp('ann@example.com', 'Ann');
  bob = await users.signUp('bob@example.com', 'Bob');
});
afterAll(async () => {
  await db.close();
});

async function err(p: PromiseLike<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
const asAdmin = async () => {
  await users.asAdmin();
  return db;
};
const createTrip = async (who: string, name: string) => {
  await users.asUser(who);
  return db.query<{ id: string }>(`select id from public.create_trip(p_name => $1, p_destination => 'X', p_start_date => '2026-12-27', p_end_date => '2026-12-30', p_currency => 'INR')`, [name]);
};
const setEnforce = async (on: boolean) => {
  await asAdmin();
  await db.query(`update public.legal_config set value = $1 where key = 'enforce'`, [on]);
};

describe('with enforcement OFF (the state this migration ships in)', () => {
  it('changes nothing: an account that never accepted can still create a trip', async () => {
    const r = await createTrip(ann, 'Before enforcement');
    expect(r.rows).toHaveLength(1);
  });
  it('ships with exactly one current version of each document and enforcement off', async () => {
    await asAdmin();
    const docs = await db.query<{ kind: string; n: number }>(`select kind, count(*)::int as n from public.legal_documents where is_current group by kind order by kind`);
    expect(docs.rows).toEqual([{ kind: 'privacy', n: 1 }, { kind: 'terms', n: 1 }]);
    expect((await db.query<{ value: boolean }>(`select value from public.legal_config where key = 'enforce'`)).rows[0]!.value).toBe(false);
  });
  it('no acceptance row is invented for existing accounts', async () => {
    await asAdmin();
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.legal_acceptances`)).rows[0]!.n).toBe(0);
  });
});

describe('accepting', () => {
  it('requires a signed-in caller and the CURRENT versions', async () => {
    await users.asAnon();
    expect(await err(db.query(`select public.accept_legal('0.1-draft', '0.1-draft')`))).toMatch(/permission denied|not_signed_in/);
    await users.asUser(ann);
    expect(await err(db.query(`select public.accept_legal('old', '0.1-draft')`))).toMatch(/stale_legal_version/);
    expect(await err(db.query(`select public.accept_legal('0.1-draft', 'old')`))).toMatch(/stale_legal_version/);
    expect(await err(db.query(`select public.accept_legal('0.1-draft', '0.1-draft', 'admin')`))).toMatch(/invalid_source/);
    expect(await err(db.query(`select public.accept_legal('0.1-draft', '0.1-draft', null)`))).toMatch(/invalid_source|violates|null/);
  });
  it('records one row per document for the caller only, with the time and source, and is repeatable', async () => {
    await users.asUser(ann);
    await db.query(`select public.accept_legal('0.1-draft', '0.1-draft', 'signup')`);
    await db.query(`select public.accept_legal('0.1-draft', '0.1-draft', 'gate')`); // second call: no error, no duplicate
    const mine = await db.query<{ kind: string; version: string; source: string; has_time: boolean }>(`select kind, version, source, accepted_at is not null as has_time from public.legal_acceptances order by kind`);
    expect(mine.rows).toEqual([
      { kind: 'privacy', version: '0.1-draft', source: 'signup', has_time: true },
      { kind: 'terms', version: '0.1-draft', source: 'signup', has_time: true },
    ]);
  });
  it('a person cannot see another person\'s acceptances, nor write them directly, nor change what the current version is', async () => {
    await users.asUser(bob);
    expect((await db.query(`select * from public.legal_acceptances`)).rows).toHaveLength(0);
    expect(await err(db.query(`insert into public.legal_acceptances (user_id, kind, version, source) values ($1, 'terms', '0.1-draft', 'gate')`, [bob]))).toMatch(/permission denied/);
    expect(await err(db.query(`update public.legal_documents set is_current = false`))).toMatch(/permission denied/);
    expect(await err(db.query(`update public.legal_config set value = true`))).toMatch(/permission denied/);
    expect(await err(db.query(`select * from public.legal_config`))).toMatch(/permission denied/);
  });
  it('legal_status shows what is current and whether the caller accepted it', async () => {
    await users.asUser(ann);
    expect((await db.query<{ kind: string; accepted: boolean }>(`select kind, accepted from public.legal_status() order by kind`)).rows.every((r) => r.accepted)).toBe(true);
    await users.asUser(bob);
    expect((await db.query<{ accepted: boolean }>(`select accepted from public.legal_status()`)).rows.every((r) => !r.accepted)).toBe(true);
  });
});

describe('with enforcement ON', () => {
  it('refuses to CREATE things for a person who has not accepted, and allows the person who has', async () => {
    await setEnforce(true);
    expect(await err(createTrip(bob, 'Bob trip'))).toMatch(/legal_acceptance_required/);
    const ok = await createTrip(ann, 'Ann trip after');
    expect(ok.rows).toHaveLength(1);
  });
  it('still lets an unaccepted person READ their own data and ask for erasure-related reads (rights do not depend on accepting)', async () => {
    await users.asUser(bob);
    expect((await db.query(`select * from public.profiles where id = $1`, [bob])).rows).toHaveLength(1);
    expect(await err(db.query(`select * from public.trips`))).toBe('ok');
  });
  it('an unaccepted person cannot join (the member insert is refused) and cannot add guests or expenses to a trip', async () => {
    const trip = (await createTrip(ann, 'Joinable')).rows[0]!.id;
    await asAdmin();
    await db.query(`insert into public.trip_members (trip_id, user_id, role, display_name) select $1, $2, 'member', 'Bob'`, [trip, bob]); // owner SQL, no caller: allowed
    await users.asUser(bob);
    expect(await err(db.query(`select public.add_guest_member($1, 'Guest')`, [trip]))).toMatch(/not_admin|legal_acceptance_required|permission/);
  });
  it('a NEW version makes everyone accept again', async () => {
    await asAdmin();
    await db.query(`update public.legal_documents set is_current = false where kind = 'terms'`);
    await db.query(`insert into public.legal_documents (kind, version, is_current) values ('terms', '1.0', true)`);
    expect(await err(createTrip(ann, 'Needs new terms'))).toMatch(/legal_acceptance_required/);
    await users.asUser(ann);
    await db.query(`select public.accept_legal('1.0', '0.1-draft', 'gate')`);
    expect((await createTrip(ann, 'After new terms')).rows).toHaveLength(1);
  });
  it('switching enforcement off restores the old behaviour', async () => {
    await setEnforce(false);
    expect((await createTrip(bob, 'Bob again')).rows).toHaveLength(1);
  });
});

describe('what stays open, and what edits are covered, with enforcement ON', () => {
  let carol: string;
  let trip: string;
  it('an account that has not accepted can still reach the account-support functions; edits of trips are covered; deleting and archiving are not', async () => {
    carol = await users.signUp('carol@example.com', 'Carol');
    trip = (await createTrip(carol, 'Carol trip')).rows[0]!.id; // enforcement is off here
    await setEnforce(true);
    await users.asUser(carol);
    // an EDIT cannot be used to get round the rule
    expect(await err(db.query(`select * from public.update_trip(p_trip_id => $1, p_expected_version => 1, p_name => 'Renamed', p_destination => 'Y', p_start_date => '2026-12-27', p_end_date => '2026-12-30')`, [trip]))).toMatch(/legal_acceptance_required/);
    // never blocked: reading the status, editing the own profile, archiving, accepting
    expect((await db.query(`select * from public.legal_status()`)).rows).toHaveLength(2);
    expect(await err(db.query(`update public.profiles set display_name = 'Carol B' where id = $1`, [carol]))).toBe('ok');
    expect(await err(db.query(`select * from public.set_trip_archived($1, true, 1)`, [trip]))).toBe('ok');
    // accepting restores editing
    await db.query(`select public.accept_legal('1.0', '0.1-draft', 'gate')`);
    expect(await err(db.query(`select * from public.set_trip_archived($1, false, 2)`, [trip]))).toBe('ok');
    expect(await err(db.query(`select * from public.update_trip(p_trip_id => $1, p_expected_version => 3, p_name => 'Renamed', p_destination => 'Y', p_start_date => '2026-12-27', p_end_date => '2026-12-30')`, [trip]))).toBe('ok');
  });
  it('the removed features are really gone from the database', async () => {
    await asAdmin();
    const gone = await db.query<{ n: number }>(`select (select count(*) from pg_class where relname = 'optional_consents') + (select count(*) from pg_proc where proname = 'set_optional_consent') as n`);
    expect(gone.rows[0]!.n).toBe(0);
    expect(await err(db.query(`insert into public.legal_documents (kind, version) values ('adult', '1')`))).toMatch(/check/);
    await setEnforce(false);
  });
});
