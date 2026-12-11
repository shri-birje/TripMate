/**
 * Regression checks on the schema built from the final migrations (#13 to #17): the repayment reversal guard, expense date window, expense scope,
 * budgets, collaboration marker, attested repayments and the private avatars bucket. Every statement must run (so a typo in a name is caught
 * here, not live) and the post-migration results must match the expectations below.
 */
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newDatabase } from './harness';

let db: PGlite;
beforeAll(async () => {
  db = await newDatabase();
});
afterAll(async () => {
  await db.close();
});

/** Catalog queries (no data is read or written) checking the final schema of migrations #13 to #17. Inlined so the test needs no other file. */
const statements: string[] = [
  "select position('repayment_proxy_side_conflict' in pg_get_functiondef('public.repayment_reversals_guard()'::regprocedure)) > 0 as m13_applied",
  "select to_regprocedure('public.repayment_proxy_side_conflict(uuid,uuid,uuid)') is not null as m13_helper",
  "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'expense_check_state'",
  "select count(*) from public.expenses e join public.trips t on t.id = e.trip_id\n where e.deleted_at is null and (e.spent_on < t.start_date - 365 or e.spent_on > t.end_date + 180)",
  "select count(*) from public.expenses e join public.trips t on t.id = e.trip_id\n where e.deleted_at is not null and (e.spent_on < t.start_date - 365 or e.spent_on > t.end_date + 180)",
  "select public.expense_date_in_window(date '2025-12-27', date '2026-12-27', date '2026-12-30') as edge_ok,\n       public.expense_date_in_window(date '2025-12-26', date '2026-12-27', date '2026-12-30') as one_too_early,\n       public.expense_date_in_window(date '2027-06-28', date '2026-12-27', date '2026-12-30') as late_edge_ok,\n       public.expense_date_in_window(date '2027-06-29', date '2026-12-27', date '2026-12-30') as one_too_late",
  "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname = 'restore_expense'",
  "select count(*) from public.expenses where scope <> 'shared'",
  "select to_regclass('public.trip_category_budgets') is null as budgets_absent",
  "select conname from pg_constraint where conname = 'expenses_scope_values'",
  "select policyname from pg_policies where schemaname='public' and tablename = 'expenses'",
  "select relname, relrowsecurity from pg_class where relname in ('trip_category_budgets','trip_member_budgets') order by relname",
  "select count(*) from public.expenses where scope <> 'shared'",
  "select p.proname, pg_get_function_arguments(p.oid) as args\n  from pg_proc p join pg_namespace n on n.oid = p.pronamespace\n where n.nspname = 'public' and p.proname in ('expense_check_state','update_expense','delete_expense','restore_expense','create_expense')\n order by 1",
  "select pg_get_function_arguments('public.expense_check_state(uuid,date,text,uuid[],jsonb,boolean)'::regprocedure) like '%p_keep_date boolean DEFAULT false' as keep_date_default_false",
  "select has_function_privilege('anon','public.create_personal_expense(uuid,uuid,text,bigint,date,text,text)','execute') as anon_can,\n       has_function_privilege('authenticated','public.create_personal_expense(uuid,uuid,text,bigint,date,text,text)','execute') as signed_in_can,\n       has_function_privilege('authenticated','public.expense_check_state(uuid,date,text,uuid[],jsonb,boolean)','execute') as keep_date_helper_open,\n       has_function_privilege('anon','public.update_expense(uuid,uuid,int,text,bigint,date,text,text,text,uuid[],jsonb,jsonb)','execute') as anon_update",
  "select privilege_type from information_schema.role_table_grants where table_name='trip_member_budgets' and grantee='authenticated'",
  "select count(*) as would_be_marked from (select trip_id from public.trip_members where user_id is not null group by trip_id having count(distinct user_id) >= 2) x",
  "select to_regclass('public.trip_collaboration') is null as marker_table_absent",
  "select count(*) from information_schema.columns where table_schema='public' and table_name='repayments' and column_name='confirmation_basis'",
  "select count(*) as marked from public.trip_collaboration",
  "select count(*) from public.repayments where confirmation_basis <> 'counterparty'",
  "select column_name from information_schema.columns where table_schema='public' and table_name='repayment_reversals' and column_name='owner_applied'",
  "select has_function_privilege('anon','public.create_attested_repayment(uuid,uuid,uuid,uuid,bigint,text,text)','execute') as anon_can,\n       has_function_privilege('authenticated','public.create_attested_repayment(uuid,uuid,uuid,uuid,bigint,text,text)','execute') as signed_in_can,\n       has_function_privilege('authenticated','public.reverse_attested_repayment(uuid,uuid,uuid,text)','execute') as undo_signed_in_can,\n       has_function_privilege('authenticated','public.repayment_owner_attest_eligible(uuid,uuid)','execute') as helper_open",
  "select privilege_type from information_schema.role_table_grants where table_name='trip_collaboration' and grantee='authenticated'",
  "select tgname from pg_trigger where tgname in ('trip_members_mark_collaborative','trip_collaboration_guard') order by 1",
  "select to_regclass('storage.objects') is not null as storage_present",
  "select count(*) from public.profiles where avatar_path is not null",
  "select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'",
  "select policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname = 'storage' and tablename = 'objects'",
  "select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'",
  "select policyname from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'avatars_%' order by 1",
  "select conname from pg_constraint where conname = 'profiles_avatar_path_own_folder'",
  "select count(*) from pg_policies where schemaname='storage' and tablename='objects' and permissive='PERMISSIVE'\n   and ((coalesce(qual,'') || ' ' || coalesce(with_check,'')) !~ 'bucket_id' or ((coalesce(qual,'') || ' ' || coalesce(with_check,'')) ~ 'avatars' and policyname not like 'avatars\\_%'))",
  "select has_function_privilege('anon','public.list_trip_member_avatars(uuid)','execute') as anon_can,\n       has_function_privilege('authenticated','public.list_trip_member_avatars(uuid)','execute') as signed_in_can",
];

describe('final-schema SQL checks (migrations #13 to #17)', () => {
  it('there are statements to run', () => {
    expect(statements.length).toBeGreaterThanOrEqual(30);
  });
  const results = new Map<string, Record<string, unknown>[]>();
  it('every statement runs without error against the migrated database', async () => {
    for (const sql of statements) {
      const r = await db.query<Record<string, unknown>>(sql);
      results.set(sql, r.rows);
    }
    expect(results.size).toBe(new Set(statements).size);
  });
  const find = (needle: string) => {
    const hit = [...results.entries()].find(([sql]) => sql.includes(needle));
    if (!hit) throw new Error('no statement contains: ' + needle);
    return hit[1];
  };
  it('#13 pre-check is true (the reversal guard carries the proxy side conflict rule)', () => {
    expect(find('m13_applied')[0]).toEqual({ m13_applied: true });
    expect(find('m13_helper')[0]).toEqual({ m13_helper: true });
  });
  it('#14 post-check: window edges true, false, true, false; deleted-expense query runs', () => {
    expect(find('edge_ok')[0]).toEqual({ edge_ok: true, one_too_early: false, late_edge_ok: true, one_too_late: false });
    expect(find('e.deleted_at is not null and')[0]).toBeDefined();
  });
  it('#15 post-checks: scope constraint, one overload each, default shown by pg_get_function_arguments, privileges', () => {
    expect(find("conname = 'expenses_scope_values'")).toHaveLength(1);
    const funcs = find("pg_get_function_arguments(p.oid)");
    expect(funcs).toHaveLength(5);
    const ecs = funcs.find((r) => r.proname === 'expense_check_state')!;
    expect(String(ecs.args)).toMatch(/p_keep_date boolean DEFAULT false$/);
    expect(find('keep_date_default_false')[0]).toEqual({ keep_date_default_false: true });
    expect(find('keep_date_helper_open')[0]).toEqual({ anon_can: false, signed_in_can: true, keep_date_helper_open: false, anon_update: false });
    expect(find("table_name='trip_member_budgets'").map((r) => r.privilege_type)).toEqual(['SELECT']);
    expect(find('relrowsecurity').every((r) => r.relrowsecurity === true)).toBe(true);
  });
  it('#16 post-checks: marker count equals the backfill expectation, columns, privileges, triggers', () => {
    expect(Number(find('as marked')[0]!.marked)).toBe(Number(find('as would_be_marked')[0]!.would_be_marked));
    expect(find("column_name='owner_applied'")).toHaveLength(1);
    expect(find('undo_signed_in_can')[0]).toEqual({ anon_can: false, signed_in_can: true, undo_signed_in_can: true, helper_open: false });
    expect(find("table_name='trip_collaboration'").map((r) => r.privilege_type)).toEqual(['SELECT']);
    expect(find("tgname in ('trip_members_mark_collaborative'").map((r) => r.tgname)).toEqual(['trip_collaboration_guard', 'trip_members_mark_collaborative']);
  });
  it('#17 post-checks: private JPEG-only 512 KB bucket, four policies, path constraint, nothing else can open it', () => {
    const buckets = find("from storage.buckets where id = 'avatars'");
    expect(buckets[0]).toMatchObject({ id: 'avatars', public: false, file_size_limit: 524288, allowed_mime_types: ['image/jpeg'] });
    expect(find("policyname like 'avatars_%'").map((r) => r.policyname)).toEqual(['avatars_delete_own', 'avatars_insert_own', 'avatars_select_own_or_shared_trip', 'avatars_update_own']);
    expect(find("conname = 'profiles_avatar_path_own_folder'")).toHaveLength(1);
    expect(Number(find("!~ 'bucket_id'")[0]!.count)).toBe(0);
    expect(find('list_trip_member_avatars')[0]).toEqual({ anon_can: false, signed_in_can: true });
  });
});
