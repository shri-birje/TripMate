/**
 * Runs EVERY SQL block of section 3 of docs/M8_VERIFICATION_PLAN.md against the database built from the final migrations, so a check that
 * names something that does not exist (or has a typo) is caught here, not live. The local database has all of #1 to #17 applied, so the
 * "pre" checks give their post-application values here; the post checks must give exactly the expected values written in the plan.
 */
import { readFileSync } from 'node:fs';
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

const plan = readFileSync(new URL('../../docs/M8_VERIFICATION_PLAN.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const section3 = plan.slice(plan.indexOf('## 3. Per migration'), plan.indexOf('## 4. Dependency security'));
const blocks = [...section3.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]!);
const statements = blocks
  .flatMap((b) => b.replace(/--[^\n]*/g, '').split(';'))
  .map((x) => x.trim())
  .filter((x) => x.length > 0);

describe('the SQL checks in the verification plan', () => {
  it('the plan has SQL blocks and statements to run', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(8);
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
