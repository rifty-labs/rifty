/** What `parcel-watcher.spec.ts` cannot make or wait for: an owner that does not answer, silence. */
import { countWrites, setWriteCount } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import { parcelWatcher } from './parcel-watcher.ts';

let store: MemoryFsSync;
let silent = false;
let reads = 0;
beforeEach(() => {
  vi.useFakeTimers();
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

const heard: string[] = [];
const callback = (_: null, events: { type: string; path: string }[]) =>
  heard.push(...events.map(({ type, path }) => `${type} ${path}`));
const options = { ignorePaths: ['/w/skip'] };

it('tells of no deletion where the owner did not answer, and of the write once it does', async () => {
  await parcelWatcher.subscribe('/w', callback, options);
  store.writeFileSync('/w/b.js', new Uint8Array([1]));
  silent = true;
  vi.advanceTimersByTime(600);
  expect(heard).toEqual([]);
  silent = false;
  vi.advanceTimersByTime(300);
  expect(heard.splice(0)).toEqual(['create /w/b.js']);
  reads = 0;
  vi.advanceTimersByTime(3000);
  expect(reads).toBe(0);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it('a subscription the owner did not answer is refused and can be made again', async () => {
  silent = true;
  await expect(parcelWatcher.subscribe('/w', callback, options)).rejects.toThrow('504');
  silent = false;
  await parcelWatcher.subscribe('/w', callback, options);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  vi.advanceTimersByTime(300);
  expect(heard.splice(0)).toEqual(['update /w/a.js']);
  await parcelWatcher.unsubscribe('/w', callback, options);
});

it('is silent of a directory that is itself ignored, and of one made again after it was removed', async () => {
  const own = { ignorePaths: ['/w'] };
  await parcelWatcher.subscribe('/w', callback, own);
  store.chmodSync('/w', 0o700);
  store.writeFileSync('/w/a.js', new Uint8Array([1, 2]));
  vi.advanceTimersByTime(300);
  await parcelWatcher.unsubscribe('/w', callback, own);
  expect(heard).toEqual([]);

  await parcelWatcher.subscribe('/w', callback, options);
  store.rmSync('/w', { recursive: true });
  vi.advanceTimersByTime(300);
  expect(heard.splice(0)).toEqual(['delete /w', 'delete /w/a.js']);
  store.mkdirSync('/w', {});
  store.writeFileSync('/w/a.js', new Uint8Array([1]));
  vi.advanceTimersByTime(300);
  expect(heard).toEqual([]);
  await parcelWatcher.unsubscribe('/w', callback, options);
});
