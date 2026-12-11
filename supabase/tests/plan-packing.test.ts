import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PlanWorld, outcome, plan } from './plan-fixture';

let w: PlanWorld;
beforeAll(async () => { w = await plan(); });
afterAll(async () => { await w.db.close(); });
const q = <T = any>(sql: string, args: unknown[] = []) => w.db.query<T>(sql, args);
const pp = (t: string, name: string, qty: number | null = 1, cat: string | null = null) => q(`select * from public.add_personal_packing_item($1,$2,$3,$4)`, [t, name, qty, cat]);
const sp = (t: string, name: string, qty = 1, cat: string | null = null, who: string | null = null) => q(`select * from public.add_shared_packing_item($1,$2,$3,$4,$5)`, [t, name, qty, cat, who]);
const tpl = (t: string, scope: string, key: string, n = 3) =>
  q<{ r: number }>(`select public.apply_packing_template($1,$2,$3,$4::jsonb) r`, [t, scope, key,
    JSON.stringify(Array.from({ length: n }, (_, i) => ({ key: `${key}.item${i}`, name: `Item ${i}`, quantity: i + 1, category: 'Misc' })))]);

describe('personal packing', () => {
  it('CRUD happy path and validation', async () => {
    await w.users.asUser(w.ravi);
    const a = (await pp(w.trip, '  Passport ', 2, 'Docs')).rows[0];
    expect(a).toMatchObject({ name: 'Passport', quantity: 2, category: 'Docs', packed: false, user_id: w.ravi, sort_order: 0 });
    expect((await pp(w.trip, 'Socks', null)).rows[0]).toMatchObject({ quantity: 1, sort_order: 1 });
    expect(await outcome(pp(w.trip, ''))).toMatch(/name_length/);
    expect(await outcome(pp(w.trip, 'x'.repeat(81)))).toMatch(/name_length/);
    expect(await outcome(pp(w.trip, 'X', 0))).toMatch(/quantity_range/);
    expect(await outcome(pp(w.trip, 'X', 1000))).toMatch(/quantity_range/);
    expect(await outcome(pp(w.trip, 'X', 1, 'c'.repeat(41)))).toMatch(/category_length/);
    const u = (await q(`select * from public.update_personal_packing_item($1,$2,'Passport 2',3,null)`, [w.trip, a.id])).rows[0];
    expect(u).toMatchObject({ name: 'Passport 2', quantity: 3, category: null });
    expect((await q(`select * from public.set_personal_packing_packed($1,$2,true)`, [w.trip, a.id])).rows[0].packed).toBe(true);
    expect(await outcome(q(`select public.delete_personal_packing_item($1,$2)`, [w.trip, a.id]))).toBe('ok');
    expect(await outcome(q(`select public.delete_personal_packing_item($1,$2)`, [w.trip, a.id]))).toMatch(/not_found/);
  });
  it('is private: not even an admin can read or touch another user items', async () => {
    await w.users.asUser(w.kim);
    const k = (await pp(w.trip, 'Kim secret')).rows[0];
    await w.users.asUser(w.asha);
    expect((await q(`select * from public.personal_packing_items`)).rows.filter((r: any) => r.user_id !== w.asha)).toHaveLength(0);
    expect(await outcome(q(`select * from public.set_personal_packing_packed($1,$2,true)`, [w.trip, k.id]))).toMatch(/not_found/);
    expect(await outcome(q(`select * from public.update_personal_packing_item($1,$2,'hack',1,null)`, [w.trip, k.id]))).toMatch(/not_found/);
    expect(await outcome(q(`select public.delete_personal_packing_item($1,$2)`, [w.trip, k.id]))).toMatch(/not_found/);
    await w.users.asUser(w.ravi);
    expect((await q(`select * from public.personal_packing_items where user_id = $1`, [w.kim])).rows).toHaveLength(0);
    await w.users.asUser(w.kim);
    expect((await q(`select * from public.personal_packing_items where id=$1`, [k.id])).rows).toHaveLength(1);
    expect(await outcome(q(`insert into public.personal_packing_items (trip_id,user_id,name) values ($1,$2,'x')`, [w.trip, w.kim]))).toMatch(/permission denied/);
  });
  it('former member, stranger and anon cannot read or write; archived is read-only', async () => {
    await w.users.asAdmin();
    await q(`insert into public.personal_packing_items (trip_id,user_id,name) values ($1,$2,'old'),($1,$3,'old')`, [w.trip, w.lena, w.omar]);
    for (const u of [w.lena, w.omar, w.sam]) {
      await w.users.asUser(u);
      expect((await q(`select * from public.personal_packing_items`)).rows).toHaveLength(0);
      expect(await outcome(pp(w.trip, 'x'))).toMatch(/trip_not_found/);
    }
    await w.users.asAnon();
    expect(await outcome(q(`select * from public.personal_packing_items`))).toMatch(/permission denied/);
    await w.users.asAdmin();
    const row = (await q(`insert into public.personal_packing_items (trip_id,user_id,name) values ($1,$2,'o') returning id`, [w.archived, w.asha])).rows[0];
    await w.users.asUser(w.asha);
    expect(await outcome(pp(w.archived, 'x'))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.update_personal_packing_item($1,$2,'x',1,null)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.set_personal_packing_packed($1,$2,true)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select public.delete_personal_packing_item($1,$2)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(tpl(w.archived, 'personal', 'beach'))).toMatch(/trip_archived/);
    expect((await q(`select * from public.personal_packing_items where trip_id=$1`, [w.archived])).rows).toHaveLength(1);
  });
});

describe('shared packing', () => {
  it('CRUD, assignment, version guard, delete rule', async () => {
    await w.users.asUser(w.ravi);
    const a = (await sp(w.trip, 'Tent', 1, 'Camp', w.m.kim)).rows[0];
    expect(a).toMatchObject({ assigned_member_id: w.m.kim, version: 1, created_by: w.ravi });
    await w.users.asUser(w.kim);
    expect((await q(`select * from public.set_shared_packing_packed($1,$2,true)`, [w.trip, a.id])).rows[0]).toMatchObject({ packed: true, version: 2 });
    const u = (await q(`select * from public.update_shared_packing_item($1,$2,2,'Big tent',2,null,null)`, [w.trip, a.id])).rows[0];
    expect(u).toMatchObject({ name: 'Big tent', quantity: 2, assigned_member_id: null, version: 3 });
    expect(await outcome(q(`select * from public.update_shared_packing_item($1,$2,2,'x',1,null,null)`, [w.trip, a.id]))).toMatch(/version_conflict/);
    expect(await outcome(q(`select public.delete_shared_packing_item($1,$2)`, [w.trip, a.id]))).toMatch(/not_allowed/);
    await w.users.asUser(w.asha);
    expect(await outcome(q(`select public.delete_shared_packing_item($1,$2)`, [w.trip, a.id]))).toBe('ok');
  });
  it('assignee must be an ACTIVE member of the SAME trip', async () => {
    await w.users.asUser(w.ravi);
    for (const bad of [w.m.otherAsha, w.m.lena, w.m.omar, w.sam]) expect(await outcome(sp(w.trip, 'x', 1, null, bad))).toMatch(/invalid_assignee/);
    expect((await sp(w.trip, 'Guest task', 1, null, w.m.guest)).rows[0].assigned_member_id).toBe(w.m.guest); // guests can be assigned
    const it = (await sp(w.trip, 'T2')).rows[0];
    expect(await outcome(q(`select * from public.update_shared_packing_item($1,$2,1,'T2',1,null,$3)`, [w.trip, it.id, w.m.otherAsha]))).toMatch(/invalid_assignee/);
    await w.users.asAdmin();
    expect(await outcome(q(`update public.shared_packing_items set assigned_member_id=$1 where id=$2`, [w.m.otherAsha, it.id]))).toMatch(/assignee_same_trip/);
  });
  it('visible to members only; strangers, former, guests-as-callers (anon) get nothing', async () => {
    await w.users.asUser(w.kim);
    expect((await q(`select * from public.shared_packing_items`)).rows.length).toBeGreaterThan(0);
    for (const u of [w.sam, w.lena, w.omar]) {
      await w.users.asUser(u);
      expect((await q(`select * from public.shared_packing_items`)).rows).toHaveLength(0);
      expect(await outcome(sp(w.trip, 'x'))).toMatch(/trip_not_found/);
    }
    await w.users.asAnon();
    expect(await outcome(sp(w.trip, 'x'))).toMatch(/permission denied/);
  });
  it('archived: every shared mutation refused; cross-trip item refused', async () => {
    await w.users.asAdmin();
    const row = (await q(`insert into public.shared_packing_items (trip_id,name,created_by) values ($1,'o',$2) returning id`, [w.archived, w.asha])).rows[0];
    await w.users.asUser(w.asha);
    expect(await outcome(sp(w.archived, 'x'))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.update_shared_packing_item($1,$2,1,'x',1,null,null)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.set_shared_packing_packed($1,$2,true)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(q(`select public.delete_shared_packing_item($1,$2)`, [w.archived, row.id]))).toMatch(/trip_archived/);
    expect(await outcome(tpl(w.archived, 'shared', 'general'))).toMatch(/trip_archived/);
    expect(await outcome(q(`select * from public.set_shared_packing_packed($1,$2,true)`, [w.trip, row.id]))).toMatch(/not_found/);
  });
});

describe('templates', () => {
  it('idempotent for personal and shared; never duplicates; reports inserted count', async () => {
    await w.users.asUser(w.kim);
    expect((await tpl(w.trip, 'personal', 'beach')).rows[0].r).toBe(3);
    expect((await tpl(w.trip, 'personal', 'beach')).rows[0].r).toBe(0);
    expect((await tpl(w.trip, 'personal', 'beach', 5)).rows[0].r).toBe(2);
    expect((await q(`select * from public.personal_packing_items where user_id=$1 and template_key like 'beach.%'`, [w.kim])).rows).toHaveLength(5);
    await w.users.asUser(w.ravi); // a different user gets their own copy
    expect((await tpl(w.trip, 'personal', 'beach')).rows[0].r).toBe(3);
    expect((await tpl(w.trip, 'shared', 'trekking')).rows[0].r).toBe(3);
    await w.users.asUser(w.kim);
    expect((await tpl(w.trip, 'shared', 'trekking')).rows[0].r).toBe(0);
    expect((await q(`select * from public.shared_packing_items where template_key like 'trekking.%'`)).rows).toHaveLength(3);
  });
  it('rejects bad scope/key/items', async () => {
    await w.users.asUser(w.kim);
    expect(await outcome(tpl(w.trip, 'everyone', 'beach'))).toMatch(/invalid_template/);
    expect(await outcome(q(`select public.apply_packing_template($1,'personal','nope','[]')`, [w.trip]))).toMatch(/invalid_template/);
    expect(await outcome(q(`select public.apply_packing_template($1,'personal','beach','[{"key":"general.x","name":"x"}]')`, [w.trip]))).toMatch(/invalid_template/);
    expect(await outcome(q(`select public.apply_packing_template($1,'personal','beach','{}')`, [w.trip]))).toMatch(/invalid_template/);
    await w.users.asUser(w.sam);
    expect(await outcome(tpl(w.trip, 'personal', 'beach'))).toMatch(/trip_not_found/);
  });
});

it('packing never touches money tables', async () => {
  await w.users.asAdmin();
  const snap = async () => JSON.stringify(await Promise.all(['expenses', 'expense_payers', 'expense_splits', 'repayments'].map(async (t) => (await q(`select * from public.${t}`)).rows)));
  const before = await snap();
  await w.users.asUser(w.asha);
  await sp(w.trip, 'Money?'); await pp(w.trip, 'Money?');
  await w.users.asAdmin();
  expect(await snap()).toBe(before);
});

describe('apply_packing_template: scope validation (migration #23)', () => {
  it('rejects a NULL, empty or unknown scope with invalid_template and writes nothing, so a malformed request never falls through to the shared list', async () => {
    await w.users.asUser(w.ravi);
    const items = JSON.stringify([{ key: 'beach.nullscope', name: 'Sunscreen' }]);
    for (const scope of [null, '', 'everyone', 'PERSONAL', 'shared ']) {
      expect(await outcome(q(`select public.apply_packing_template($1,$2,'beach',$3::jsonb)`, [w.trip, scope, items]))).toMatch(/invalid_template/);
    }
    await w.users.asAdmin();
    expect((await q(`select 1 from public.shared_packing_items where template_key = 'beach.nullscope'`)).rows).toHaveLength(0);
    expect((await q(`select 1 from public.personal_packing_items where template_key = 'beach.nullscope'`)).rows).toHaveLength(0);
  });
});
