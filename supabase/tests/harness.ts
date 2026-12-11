import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

/**
 * Shared set-up for database tests.
 *
 * Runs the project's REAL migration files, in order, against a real Postgres
 * engine (PGlite, inside Node - no Docker). Supabase provides a few things we
 * have to imitate: the `anon` and `authenticated` roles, the auth.users table,
 * auth.uid(), and its habit of granting broad default permissions on new tables
 * (our migrations must remove those, so we reproduce them to prove they do).
 *
 * "Acting as" a user = switching to the `authenticated` role and setting the
 * session value Supabase derives from a login token.
 */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export function readMigration(file: string): string {
  return readFileSync(MIGRATIONS_DIR + file, 'utf8');
}

export const SUPABASE_STAND_IN = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  -- A STAND-IN for Supabase Vault (the real one only exists on Supabase). Same names and shapes as the parts we use:
  -- vault.secrets, vault.decrypted_secrets and vault.create_secret(). Like the real Vault, the schema is closed to the
  -- app roles (no usage granted to anon or authenticated). The "encryption" here is only a reversible encoding: it lets
  -- the tests prove OUR logic (who may read, what is stored, when it is deleted); real encryption is checked live.
  create schema vault;
  create table vault.secrets (
    id uuid primary key default gen_random_uuid(),
    name text unique,
    description text not null default '',
    secret text not null,
    key_id uuid,
    nonce bytea,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create view vault.decrypted_secrets as
    select id, name, description, secret,
           convert_from(decode(substr(secret, 16), 'base64'), 'UTF8') as decrypted_secret,
           key_id, nonce, created_at, updated_at
      from vault.secrets;
  create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null)
  returns uuid language plpgsql as $$
  declare v_id uuid;
  begin
    insert into vault.secrets (name, description, secret, key_id)
    values (new_name, coalesce(new_description, ''), 'standin-base64:' || encode(convert_to(new_secret, 'UTF8'), 'base64'), new_key_id)
    returning id into v_id;
    return v_id;
  end;
  $$;
  -- A STAND-IN for Supabase Storage (the real one only exists on Supabase): the two tables and the folder helper the avatar policies use.
  -- Like the real one, objects are protected by row-level security, and the app roles may use the schema.
  create schema storage;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id),
    name text,
    owner uuid default auth.uid(),
    created_at timestamptz not null default now()
  );
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:greatest(cardinality(string_to_array(name, '/')) - 1, 0)]
  $$;
  grant usage on schema storage to anon, authenticated;
  grant select, insert, update, delete on storage.objects to anon, authenticated;
  grant select on storage.buckets to anon, authenticated;
  -- Supabase's generous defaults, which the migrations have to tighten:
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

/**
 * A database with every migration applied. The per-account rate limits of migration #29 are switched OFF by default (their triggers are dropped) because many
 * suites create far more trips and expenses as one account than any person could in an hour; rate-limits.test.ts asks for them with { rateLimits: true }.
 * Nothing else about the schema, grants or policies differs.
 */
export async function newDatabase(opts: { rateLimits?: boolean } = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STAND_IN);
  for (const file of migrationFiles()) await db.exec(readMigration(file));
  if (!opts.rateLimits) await dropRateLimitTriggers(db);
  return db;
}

export async function dropRateLimitTriggers(db: PGlite): Promise<void> {
  await db.exec(`do $$ declare r record; begin for r in select g.tgname, c.relname from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and g.tgname like 'rl\\_%' loop execute format('drop trigger %I on public.%I', r.tgname, r.relname); end loop; end $$`);
}

export class TestUsers {
  constructor(private db: PGlite) {}

  asAdmin = () => this.db.exec('reset role');
  asAnon = () => this.db.exec(`reset role; set role anon; select set_config('request.jwt.claim.sub', '', false)`);
  asUser = (id: string) =>
    this.db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub', '${id}', false)`);

  /** Creates an account (the sign-up trigger makes the profile). Returns the new user id. */
  async signUp(email: string, displayName?: string): Promise<string> {
    await this.asAdmin();
    const meta = displayName ? JSON.stringify({ display_name: displayName }) : null;
    const r = await this.db.query<{ id: string }>(
      'insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id',
      [email, meta],
    );
    return r.rows[0]!.id;
  }
}
