/**
 * One random program in a Worker of its own (code not run yet), the replica: a recursion that writes at each
 * frame on its way up from the end of the stack, its error caught, until a write returns; then any sync fs calls
 * near the end. Then, the stack free, what of it is saved. Public surface only.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { type Disk, type Files, atHeight, open } from './opfs-stack-end.fixture.ts';
import type { OpfsFsSync } from './opfs-sync.ts';

/** `files`: a disk that holds an image: the first save of an empty one writes the whole tree, a lost change too. */
const { seed, files } = workerData as { seed: number; files: Files };
let state = Math.imul(seed, 2_654_435_761);
const roll = (below: number): number => {
  state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
  return (state >>> 8) % below;
};

// A drain that stops says so only by a rejection nobody holds: the first not of the stack ends every wait.
let stopped = (_: string) => {};
const stop = new Promise<string>((resolve) => {
  stopped = resolve;
});
process.on('unhandledRejection', (error) => {
  if (!String(error).includes('call stack')) stopped(`unhandled: ${String(error)}`);
});

const PATHS = Array.from({ length: 12 }, (_, n) => `/p${n}`);
/** What a reader sees at each path. */
const view = (fs: OpfsFsSync) =>
  PATHS.map((path) => {
    if (!fs.existsSync(path)) return 'absent';
    const stat = fs.statSync(path);
    return `${stat.mode} ${stat.isDirectory ? 'dir' : fs.readFileBytesSync(path)}`;
  });

const disk: Disk = { files };
const fs = await open(disk);
const calls = [
  (path: string, n: number) => fs.writeFileSync(path, new Uint8Array([n])),
  (path: string, n: number) => fs.writeFileSync(path, new Uint8Array([n, n])),
  (path: string) => fs.rmSync(path, { recursive: true, force: true }),
  (path: string) => fs.renameSync(path, PATHS[roll(12)] as string),
  (path: string) => fs.chmodSync(path, 0o600),
  (path: string) => fs.mkdirSync(path),
];
/** By path: the last call that changed it threw a `RangeError`. */
const byThrown = new Map<string, boolean>();
disk.refuses = seed % 2 === 1;
let returned = false;
const through = (run: () => void, ..._slots: number[]) => run();
through(() => {}, 0); // warm
let top = 0;
for (let after = 0; after < 60 && top < 2_000; after += Number(returned)) {
  // Up from the end, a write at each frame until one returns; then any call, at any height up to twice that.
  if (!returned) top += 1;
  const height = returned ? 1 + roll(2 * top) : top;
  const call = calls[returned ? Math.max(0, roll(9) - 3) : 0] as (typeof calls)[number];
  const path = PATHS[roll(12)] as string;
  const before = view(fs);
  const slots = new Array<number>(roll(17)).fill(0); // less than a frame: where between two heights
  let threw = false;
  const attempt = () => {
    try {
      call(path, height % 251);
      returned = true;
    } catch (error) {
      threw = error instanceof RangeError; // else the answer of fs: ENOENT, EEXIST
    }
  };
  atHeight(height, () => through(attempt, ...slots));
  view(fs).forEach((now, n) => {
    if (now !== before[n]) byThrown.set(PATHS[n] as string, threw);
  });
}

const fence = () =>
  Promise.race([
    fs.fence().then(
      () => 'resolves',
      (error: unknown) => `rejects with ${(error as Error).name}`,
    ),
    stop,
  ]);
// A save whose promise got no executor: `fence()` rejects with a `RangeError`, no other path does.
const fenced = await fence();
const first = await Promise.race([fs.flush(), stop]);
disk.refuses = false;
if (typeof first !== 'string') fs.writeFileSync('/later', new Uint8Array([7]));
const last = typeof first === 'string' ? first : await Promise.race([fs.flush(), stop]);
// It has ended: `fence()` waits for it no more. One that never reached a batch stays.
const fencedLast = await fence();
const again = await open({ files: new Map(disk.files) });
const saved = view(again);
const lost = PATHS.filter((_, n) => view(fs)[n] !== saved[n]);
const silent = lost.filter(
  (path) => typeof last === 'string' || !last.anyFailure?.((failed) => failed === path),
);
parentPort?.postMessage({
  seed,
  fenced,
  fencedLast,
  flush: typeof last === 'string' ? last : 'answers',
  later: again.existsSync('/later'),
  /** Neither saved nor named, and the call that made it did not throw. */
  silentOfReturned: silent.filter((path) => byThrown.get(path) !== true),
  silentOfThrown: silent.filter((path) => byThrown.get(path) === true).length,
  named: lost.length - silent.length,
});
process.exit(0);
