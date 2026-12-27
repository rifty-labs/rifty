/** What `parcel-watcher.spec.ts` cannot make or wait for: an owner that does not answer, silence. */
import { countWrites, setWriteCount } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { markOwnerUnanswered } from '../../ipc/owner-unanswered.ts';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '../fs-sync-mirror.ts';
import { parcelWatcher as binding } from './index.ts';

const realm = globalThis as { __RIFTY_ASSETS_URL?: string };
realm.__RIFTY_ASSETS_URL = '/nowhere';
let missing = '';
try {
  binding();
} catch (error) {
  missing = (error as Error).message;
}
realm.__RIFTY_ASSETS_URL = undefined;
const parcelWatcher = binding();
let store: MemoryFsSync;
let silent: boolean | string = false;
let huge = '';
let reads = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  silent = false;
  huge = '';
  store = new MemoryFsSync();
  store.mkdirSync('/w/skip', { recursive: true });
  store.writeFileSync('/w/a.js', new Uint8Array([1]));
  store.writeFileSync('/w/skip/s.js', new Uint8Array([1]));
  countWrites(store);
  for (const name of ['readdirSync', 'statSync', 'lstatSync'] as const) {
    const read = store[name].bind(store) as (path: string) => never;
    store[name] = (path: string) => {
      if (silent === true || silent === path) {
        if (silent === path) silent = false;
        const error = new Error('child filesystem transport failed (504)');
        markOwnerUnanswered(error);
        throw error;
      }
      if (name === 'readdirSync' && path === huge)
        throw Object.assign(new Error('SAB ring payload (9 bytes) exceeds capacity (8 bytes)'), {
          code: 'ERINGPAYLOAD',
        });
      if (path.startsWith('/w/skip/')) throw new Error(`read ${path}`);
      reads += 1;
      return read(path);
    };
  }
  setSyncMirror(store);
});
afterEach(() => {
  vi.useRealTimers();
  setWriteCount(() => null);
  resetSyncMirror();
});

/** The callbacks come in turns of their own. */
async function pass(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate);
}
const heard: string[] = [];
const callback = (error: Error | null, events: { type: string; path: string }[]) => {
  if (error) heard.push(`${error}`);
  heard.push(...events.map(({ type, path }) => `${type} ${path}`));
};
const options = { ignorePaths: ['/w/skip'] };

it('names its file where it is not served, and reads it at the next load', () => {
  expect(missing).toContain(
    'rifty: @parcel/watcher could not load parcel-watcher.js (/nowhere/parcel-watcher.js): ENOENT',
  );
});

it('tells of no deletion where the owner did not answer, and of the write once it does', async () => {
  await parcelWatcher.subscribe('/w', callback, options);
  store.writeFileSync('/w/b.js', new Uint8Array([1]));
  silent = true;
  await pass(600);
  expect(heard).toEqual([]);
  silent = false;
  await pass(300);
  expect(heard.splice(0)).toEqual(['create /w/b.js']);
  reads = 0;
  await pass(3000);
  expect(reads).toBe(0);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it.each(['/w', '/w/a.js', '/w/dir', '/w/dir/b.js'])(
  'one read of %s without an answer: no event, the next look tells the truth',
  async (path) => {
    store.mkdirSync('/w/dir', {});
    store.writeFileSync('/w/dir/b.js', new Uint8Array([1]));
    await parcelWatcher.subscribe('/w', callback, options);
    silent = path;
    store.writeFileSync('/w/c.js', new Uint8Array([1]));
    store.rmSync('/w/a.js', {});
    if (path === '/w/a.js') store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
    await pass(250);
    expect([silent, heard]).toEqual([false, []]);
    await pass(250);
    expect(heard.splice(0)).toEqual([
      path === '/w/a.js' ? 'update /w/a.js' : 'delete /w/a.js',
      'create /w/c.js',
    ]);
    await parcelWatcher.unsubscribe('/w', callback, options);
  },
);

it('a directory too large to be listed is refused, and ends a subscription it grew under', async () => {
  const why =
    "Error: Unable to read '/w/many': its list of entries is too large for one answer: SAB ring payload (9 bytes) exceeds capacity (8 bytes)";
  store.mkdirSync('/w/many', {});
  huge = '/w/many';
  await expect(parcelWatcher.subscribe('/w', callback, options)).rejects.toThrow(why.slice(7));
  huge = '';
  await parcelWatcher.subscribe('/w', callback, options);
  huge = '/w/many';
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  await pass(300);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2, 3]));
  await pass(600);
  expect(heard.splice(0)).toEqual([why]);
  await parcelWatcher.unsubscribe('/w', callback, options);
  huge = '';
  await parcelWatcher.subscribe('/w', callback, options);
  store.writeFileSync('/w/a.js', new Uint8Array([1]));
  await pass(300);
  expect(heard.splice(0)).toEqual(['update /w/a.js']);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it('a subscription the owner did not answer is refused and can be made again', async () => {
  silent = true;
  await expect(parcelWatcher.subscribe('/w', callback, options)).rejects.toThrow('504');
  silent = false;
  await parcelWatcher.subscribe('/w', callback, options);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  await pass(300);
  expect(heard.splice(0)).toEqual(['update /w/a.js']);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it('is silent of a directory that is itself ignored, and of one made again after it was removed', async () => {
  const own = { ignorePaths: ['/w'] };
  await parcelWatcher.subscribe('/w', callback, own);
  store.chmodSync('/w', 0o700);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  await pass(300);
  await parcelWatcher.unsubscribe('/w', callback, own);
  expect(heard).toEqual([]);

  await parcelWatcher.subscribe('/w', callback, options);
  store.rmSync('/w', { recursive: true });
  await pass(300);
  expect(heard.splice(0)).toEqual(['delete /w', 'delete /w/a.js']);
  store.mkdirSync('/w', {});
  store.writeFileSync('/w/a.js', new Uint8Array([1]));
  await pass(300);
  expect(heard).toEqual([]);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

// Natively the thread pool decides: 27 runs of 300 (Node 24.16.0, 2.6.0) ended the second `subscribe`
// before the `unsubscribe`. So the browser specs compare the answers alone.
it('calls made at once end in their order, and the last one holds', async () => {
  const order: string[] = [];
  const calls = (['subscribe', 'unsubscribe', 'subscribe'] as const).map((name) =>
    parcelWatcher[name]('/w', callback, options).then(() => order.push(name)),
  );
  order.push('called');
  await Promise.all(calls);
  expect(order).toEqual(['called', 'subscribe', 'unsubscribe', 'subscribe']);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  await pass(300);
  expect(heard.splice(0)).toEqual(['update /w/a.js']);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it('calls no function once its `unsubscribe` is over', async () => {
  await parcelWatcher.subscribe('/w', callback, options);
  await pass(300);
  const ended = parcelWatcher
    .unsubscribe('/w', callback, options)
    .then(() => heard.push('unsubscribed'));
  await new Promise(setImmediate);
  // The turn is held past the next look.
  store.writeFileSync('/w/b.js', new Uint8Array([1]));
  vi.advanceTimersByTime(300);
  await ended;
  await pass(300);
  expect(heard.splice(0)).toEqual(['unsubscribed']);
});
