/** What `parcel-watcher.spec.ts` cannot make or wait for: an owner that does not answer, silence. */
import { countWrites, setWriteCount } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
let silent = false;
let reads = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  silent = false;
  store = new MemoryFsSync();
  store.mkdirSync('/w/skip', { recursive: true });
  store.writeFileSync('/w/a.js', new Uint8Array([1]));
  store.writeFileSync('/w/skip/s.js', new Uint8Array([1]));
  countWrites(store);
  for (const name of ['readdirSync', 'statSync', 'lstatSync'] as const) {
    const read = store[name].bind(store) as (path: string) => never;
    store[name] = (path: string) => {
      if (silent) throw new Error('child filesystem transport failed (504)');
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
const callback = (_: null, events: { type: string; path: string }[]) =>
  heard.push(...events.map(({ type, path }) => `${type} ${path}`));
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
