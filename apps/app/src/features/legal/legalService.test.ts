import { describe, expect, it } from 'vitest';
import { acceptLegal, readCurrentVersions, readLegalState, type LegalClient } from './legalService';

const rows = (accepted: [boolean, boolean]) => [
  { kind: 'privacy', current_version: 'p2', accepted: accepted[0] },
  { kind: 'terms', current_version: 't2', accepted: accepted[1] },
];
const rpc = (result: { data?: unknown; error?: { code?: string; message?: string } | null }): LegalClient => ({
  rpc: async () => ({ data: result.data ?? null, error: result.error ?? null }),
  from: () => ({ select: () => ({ eq: async () => ({ data: null, error: null }) }) }),
});

describe('readLegalState', () => {
  it('ready and accepted only when every document is accepted', async () => {
    expect(await readLegalState(rpc({ data: rows([true, true]) }))).toEqual({ kind: 'ready', termsVersion: 't2', privacyVersion: 'p2', accepted: true });
    for (const a of [[false, true], [true, false], [false, false]] as [boolean, boolean][]) {
      expect(await readLegalState(rpc({ data: rows(a) }))).toMatchObject({ kind: 'ready', accepted: false });
    }
  });
  it('a database without migration #18 is "not installed", so nobody is locked out', async () => {
    expect(await readLegalState(rpc({ error: { code: 'PGRST202', message: 'no function' } }))).toEqual({ kind: 'not_installed' });
    expect(await readLegalState(rpc({ error: { code: '42883' } }))).toEqual({ kind: 'not_installed' });
  });
  it('other failures are errors (never silently "accepted"), and network ones say so', async () => {
    expect(await readLegalState(rpc({ error: { code: '500', message: 'boom' } }))).toMatchObject({ kind: 'error', network: false });
    expect(await readLegalState(rpc({ error: { message: 'Failed to fetch' } }))).toMatchObject({ kind: 'error', network: true });
  });
  it('a malformed or incomplete answer is an error, not acceptance', async () => {
    expect(await readLegalState(rpc({ data: 'nope' }))).toMatchObject({ kind: 'error' });
    expect(await readLegalState(rpc({ data: [{ kind: 'terms', current_version: 't', accepted: true }] }))).toMatchObject({ kind: 'error' });
    expect(await readLegalState(rpc({ data: [{ kind: 'terms' }] }))).toMatchObject({ kind: 'error' });
  });
});

describe('acceptLegal and readCurrentVersions', () => {
  const args = { termsVersion: 't2', privacyVersion: 'p2', source: 'gate' as const };
  it('succeeds, reports a stale version, and a lost connection', async () => {
    expect(await acceptLegal(rpc({}), args)).toEqual({ ok: true });
    expect(await acceptLegal(rpc({ error: { message: 'stale_legal_version' } }), args)).toMatchObject({ ok: false, stale: true });
    expect(await acceptLegal(rpc({ error: { message: 'Failed to fetch' } }), args)).toMatchObject({ ok: false, stale: false });
  });
  it('current versions come from the current rows only, else null', async () => {
    const c = (data: unknown, error: { message: string } | null = null): LegalClient => ({
      rpc: async () => ({ data: null, error: null }),
      from: () => ({ select: () => ({ eq: async () => ({ data, error }) }) }),
    });
    expect(await readCurrentVersions(c([{ kind: 'terms', version: 't2' }, { kind: 'privacy', version: 'p2' }]))).toEqual({ terms: 't2', privacy: 'p2' });
    expect(await readCurrentVersions(c([{ kind: 'terms', version: 't2' }]))).toBeNull();
    expect(await readCurrentVersions(c(null, { message: 'x' }))).toBeNull();
  });
});
