import type { FsSync } from './fs-sync.ts';
import { layeredFile } from './open-file/layer.ts';

const WRITES = [
  'writeFileSync',
  'writeFileRangeSync',
  'mkdirSync',
  'rmSync',
  'renameSync',
  'copyFileSync',
  'cpSync',
  'symlinkSync',
  'chmodSync',
  'utimes',
  'lutimesSync',
] as const satisfies readonly (keyof FsSync)[];
/** Writers a store may have of its own: an editor's save, a snapshot's times. */
const OWN_WRITES = ['loadFixture', 'restoreStatSync'] as const;

let source: () => number | null = () => null;
let mounts = 0;

/**
 * How often what the realm shows of its store changed: the same number as before = nothing did.
 * `null`: nobody counts, a caller has to look.
 */
export function writeCount(): number | null {
  const count = source();
  return count === null ? null : count + mounts;
}

/** A view of this realm shows another tree (a package mounted), with nothing written. */
export function countMount(): void {
  mounts += 1;
}

/** In a guest realm: the owner counts, it is asked. */
export function setWriteCount(read: () => number | null): void {
  source = read;
}

/**
 * Counts every change of the realm's store itself, not of a view over it: whichever view, tab or
 * process it comes through, it ends in one of these calls. One that throws counts too, it may have
 * changed a part. Not a write to an open file with no name left: no path shows it.
 */
export function countWrites(store: FsSync): void {
  let count = 0;
  const counted = <T>(run: () => T): T => {
    try {
      return run();
    } finally {
      count += 1;
    }
  };
  for (const name of [...WRITES, ...OWN_WRITES]) {
    const write: unknown = Reflect.get(store, name);
    if (typeof write !== 'function') continue;
    Object.defineProperty(store, name, {
      value: (...args: unknown[]): unknown => counted(() => Reflect.apply(write, store, args)),
      configurable: true,
      writable: true,
    });
  }
  const open = store.openFileSync;
  store.openFileSync = (path) =>
    layeredFile(open.call(store, path), { change: (_path, _kind, run) => counted(run) });
  setWriteCount(() => count);
}
