/** The realm that holds the store hears its room later (OPFS); a process gets it at once. Parity: `fs/statfs`. */
import { setStoreSpace } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { statfs, statfsPromise } from './fs-statfs.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';

const GiB = 2 ** 30;
beforeEach(() => resetSyncMirror());
afterEach(() => resetSyncMirror());

it('waits for a store that answers later, whatever the program made of Promise', async () => {
  setStoreSpace(async () => ({ quota: 4 * GiB, usage: GiB }));
  const own = globalThis.Promise;
  globalThis.Promise = class extends own<unknown> {} as PromiseConstructor;
  try {
    expect(await statfsPromise('/')).toMatchObject({ blocks: 2 ** 20, bavail: 0.75 * 2 ** 20 });
  } finally {
    globalThis.Promise = own;
  }
});

it('hands on a failed reading', async () => {
  const failed = new Error('no estimate');
  setStoreSpace(() => Promise.reject(failed));
  await expect(statfsPromise('/')).rejects.toBe(failed);
  expect(await new Promise((done) => statfs('/', done))).toBe(failed);
});

it('a store in memory after a stored one has no number', async () => {
  setStoreSpace(() => ({ quota: GiB, usage: 0 }));
  resetSyncMirror();
  await expect(statfsPromise('/')).rejects.toMatchObject({ feature: 'fs.promises.statfs' });
});
