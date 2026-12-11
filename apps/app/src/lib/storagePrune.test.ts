import { describe, expect, it, vi } from 'vitest';
import { pruneFolder } from './storagePrune';

describe('pruneFolder', () => {
  it('removes every file in the folder except the one in use', async () => {
    const remove = vi.fn(async () => ({}));
    await pruneFolder({ list: async () => ({ data: [{ name: 'a.jpg' }, { name: 'b.jpg' }, { name: 'c.jpg' }], error: null }), remove }, 'f', 'f/b.jpg');
    expect(remove).toHaveBeenCalledWith(['f/a.jpg', 'f/c.jpg']);
  });
  it('removes nothing when only the current file is there', async () => {
    const remove = vi.fn(async () => ({}));
    await pruneFolder({ list: async () => ({ data: [{ name: 'b.jpg' }], error: null }), remove }, 'f', 'f/b.jpg');
    expect(remove).not.toHaveBeenCalled();
  });
  it('never throws: a failing list, or a bucket that cannot list, is ignored', async () => {
    await expect(pruneFolder({ list: async () => { throw new Error('offline'); }, remove: async () => ({}) }, 'f', null)).resolves.toBeUndefined();
    await expect(pruneFolder({ remove: async () => ({}) }, 'f', null)).resolves.toBeUndefined();
    await expect(pruneFolder(undefined, 'f', null)).resolves.toBeUndefined();
  });
});
