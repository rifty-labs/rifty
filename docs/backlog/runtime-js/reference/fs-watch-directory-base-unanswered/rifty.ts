import { promisesMembers } from '../../../../../packages/runtime-js/src/builtins/fs-members.ts';
import {
  MemoryFsSync,
  resetSyncMirror,
  setSyncMirror,
} from '../../../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import {
  unwatchFile,
  watch,
  watchFile,
} from '../../../../../packages/runtime-js/src/builtins/fs-watch.ts';
import { markOwnerUnanswered } from '../../../../../packages/runtime-js/src/ipc/owner-unanswered.ts';
// rifty's column of the table: the shipped fs-watch.ts over MemoryFsSync, in this Node process (no
// browser). The owner's "no answer" is the transport's own marked error (`markOwnerUnanswered`, as
// the Service Worker's 504 in `no-coi-child-transport.ts`), thrown by the store. Real timers: the
// store's mtime is a primordial `Date.now`. One JSON line per row on stdout.
// Usage (repo root): npx tsx <this dir>/rifty.ts > rifty-main.jsonl   (E91_MOMENTS=a,b: those only)
import { setWriteCount } from '../../../../../packages/vfs/src/write-count.ts';
import { INTERVAL, OBSERVE_MS, UNANSWERED, WHEN, applyEdit, fmt, key, rows } from './axes.mjs';

const unanswered = () => {
  const error = new Error('child filesystem transport failed (504); mutation outcome unknown');
  markOwnerUnanswered(error);
  return error;
};
const bytes = (s: string) => new TextEncoder().encode(s);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const moments = process.env.E91_MOMENTS?.split(',') ?? [...UNANSWERED, 'reg-readdir2'];
let n = 0;

for (const row of rows() as Iterable<Record<string, string>>) {
  for (const moment of moments) {
    setWriteCount(() => null);
    const R = `/r${n++}`;
    const store = new MemoryFsSync();
    const at = (p: string) => `${R}/${p}`;
    store.mkdirSync(at('w/sub'), { recursive: true });
    store.mkdirSync(at('out'), {});
    store.writeFileSync(at('w/old'), bytes('1'));
    store.writeFileSync(at('w/sub/old'), bytes('1'));
    store.writeFileSync(at('out/o'), bytes('oooo'));
    let busy = false;
    let firstLeft = 0;
    let firstMethod = '';
    const mirror = new Proxy(store, {
      get(t, k) {
        const v = Reflect.get(t, k, t);
        if (typeof v !== 'function') return v;
        return (...a: unknown[]) => {
          if (busy) throw unanswered();
          if (firstLeft > 0 && (firstMethod === '*' || k === firstMethod)) {
            firstLeft--;
            throw unanswered();
          }
          return v.apply(t, a);
        };
      },
    });
    setSyncMirror(mirror as never);
    const seen: string[] = [];
    const target = at(row.watched);
    const recursive = row.target === 'dir-recursive';
    const dirWatch = row.api === 'watch' && row.target.startsWith('dir');
    if (moment === 'poll1') {
      setTimeout(() => {
        busy = true;
      }, 45);
      setTimeout(() => {
        busy = false;
      }, 110);
    }
    if (moment === 'reg') busy = true;
    if (moment === 'reg-call1') [firstLeft, firstMethod] = [1, '*'];
    if (moment === 'reg-first')
      [firstLeft, firstMethod] = [1, dirWatch ? 'readdirSync' : 'statSync'];
    if (moment === 'reg-readdir2') [firstLeft, firstMethod] = [dirWatch ? 2 : 0, 'readdirSync'];
    let stop = () => {};
    try {
      if (row.api === 'watch') {
        const w = watch(target, { interval: INTERVAL, recursive }, (e, f) =>
          seen.push(`${e} ${f}`),
        );
        w.on('error', (e) => seen.push(`error ${(e as { code?: string }).code}`));
        stop = () => w.close();
      } else if (row.api === 'watchFile') {
        watchFile(target, { interval: INTERVAL }, (c, p) => seen.push(`${fmt(p)}->${fmt(c)}`));
        stop = () => unwatchFile(target);
      } else {
        const r = (promisesMembers.watch as (...a: unknown[]) => unknown)(target, { recursive });
        if (r instanceof Promise)
          r.catch((e: Error & { code?: string }) => seen.push(`throw ${e.code ?? e.name}`));
      }
    } catch (e) {
      const err = e as Error & { code?: string };
      seen.push(`throw ${err.code ?? (err.message.includes('504') ? 'transport-504' : err.name)}`);
    }
    busy = false;
    firstLeft = 0;
    const ops = {
      write: (p: string, s: string) => store.writeFileSync(at(p), bytes(s)),
      unlink: (p: string) => store.rmSync(at(p), {}),
      rename: (a: string, b: string) => store.renameSync(at(a), at(b)),
    };
    await sleep(WHEN[row.when as keyof typeof WHEN]);
    await applyEdit(ops, row.edit, row.entry, sleep);
    await sleep(OBSERVE_MS);
    stop();
    await sleep(20);
    console.log(JSON.stringify({ key: `${key(row)}|${moment}`, seen }));
    resetSyncMirror();
  }
}
