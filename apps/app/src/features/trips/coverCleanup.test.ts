import { describe, expect, it, vi } from 'vitest';
import { runCoverCleanup, type CleanupClient } from './coverCleanup';

const T = '11111111-1111-4111-8111-111111111111';
const P1 = `${T}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const P2 = `${T}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;

function fake(opts: { listed?: string[]; removeFails?: Set<string>; completeFalse?: Set<string>; offline?: boolean } = {}) {
  const calls: string[] = [];
  const client: CleanupClient = {
    rpc: async (fn, args) => {
      calls.push(`${fn}${args?.p_path ? ':' + args.p_path : ''}`);
      if (opts.offline) throw new Error('Failed to fetch');
      if (fn === 'list_my_cover_cleanups') return { data: (opts.listed ?? []).map((object_path) => ({ object_path })), error: null };
      return { data: [!(opts.completeFalse?.has(String(args?.p_path)))], error: null };
    },
    storage: { from: (b) => ({ remove: async (paths) => { calls.push(`remove:${b}:${paths[0]}`); if (opts.offline) throw new Error('Failed to fetch'); return { error: opts.removeFails?.has(paths[0]!) ? { message: 'refused' } : null }; } }) },
  };
  return { client, calls };
}

describe('runCoverCleanup', () => {
  it('removes each file from trip-covers only, then clears its record', async () => {
    const { client, calls } = fake();
    expect(await runCoverCleanup(client, [P1, P2])).toEqual({ done: 2, pending: 0 });
    expect(calls).toEqual([`remove:trip-covers:${P1}`, `complete_cover_cleanup:${P1}`, `remove:trip-covers:${P2}`, `complete_cover_cleanup:${P2}`]);
  });
  it('a failed Storage delete leaves the record for a retry, and never touches other paths', async () => {
    const { client, calls } = fake({ removeFails: new Set([P1]) });
    expect(await runCoverCleanup(client, [P1, P2])).toEqual({ done: 1, pending: 1 });
    expect(calls).not.toContain(`complete_cover_cleanup:${P1}`);
  });
  it('the server refusing to clear a record (file still there) counts as pending', async () => {
    const { client } = fake({ completeFalse: new Set([P1]) });
    expect(await runCoverCleanup(client, [P1])).toEqual({ done: 0, pending: 1 });
  });
  it('with no paths it retries whatever is still listed (the sweep), and is a no-op when nothing is', async () => {
    expect(await runCoverCleanup(fake({ listed: [P2] }).client)).toEqual({ done: 1, pending: 0 });
    const empty = fake();
    expect(await runCoverCleanup(empty.client)).toEqual({ done: 0, pending: 0 });
    expect(empty.calls).toEqual(['list_my_cover_cleanups']);
  });
  it('ignores anything that is not a trip cover path (an avatar path, another bucket, traversal)', async () => {
    const { client, calls } = fake();
    expect(await runCoverCleanup(client, ['avatars/x.jpg', '../x', `${T}/a/b.jpg`, 'plain'])).toEqual({ done: 0, pending: 0 });
    expect(calls).toEqual([]);
  });
  it('offline: never throws, reports pending, and repeating is harmless', async () => {
    const { client } = fake({ offline: true });
    expect(await runCoverCleanup(client, [P1])).toEqual({ done: 0, pending: 1 });
    expect(await runCoverCleanup(client)).toEqual({ done: 0, pending: 0 });
  });
  it('duplicates are removed once', async () => {
    const remove = vi.fn(async () => ({ error: null }));
    const client: CleanupClient = { rpc: async () => ({ data: [true], error: null }), storage: { from: () => ({ remove }) } };
    await runCoverCleanup(client, [P1, P1]);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
