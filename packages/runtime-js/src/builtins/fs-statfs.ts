/**
 * `fs.statfs` / `fs.promises.statfs` (Node v24.16.0) over what the browser gives the site for the realm's
 * store (ADR-0443, correction 2026-12-29). No number for a store in memory: a named refusal.
 */
import { NotImplementedError } from '@riftydev/io';
import { type StoreSpace, storeSpace } from '@riftydev/vfs/internal';
import { validatedPath } from './fs-arguments.ts';
import { cbOf, deliver } from './fs-callback.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { statStrictOrNull } from './fs-fd-sync.ts';
import { ioTurn, stillInFlight } from './fs-io-turn.ts';
import { followedPath } from './fs-path.ts';

/** The unit the counts are given in, `Stats.blksize`'s. */
const BLOCK = 4096;
const { floor, max } = Math;

class StatFs<T extends number | bigint> {
  // 0 = undefined for this filesystem (statfs(2)): no browser tells a type or counts files.
  type: T;
  bsize: T;
  frsize: T;
  blocks: T;
  bfree: T;
  bavail: T;
  files: T;
  ffree: T;
  constructor({ quota, usage }: StoreSpace, as: (n: number) => T) {
    const free = as(floor(max(0, quota - usage) / BLOCK));
    this.type = as(0);
    this.bsize = as(BLOCK);
    this.frsize = as(BLOCK);
    this.blocks = as(floor(quota / BLOCK));
    this.bfree = free;
    this.bavail = free;
    this.files = as(0);
    this.ffree = as(0);
  }
}

type StatFsOptions = { bigint?: unknown };
const NUMBERS: StatFsOptions = { bigint: false };

function statfsLater(
  name: string,
  path: string,
  bigint: boolean,
): Promise<StatFs<number | bigint>> {
  const shaped = (space: StoreSpace | null): StatFs<number | bigint> => {
    if (space === null)
      throw new NotImplementedError(name, 'nothing measures the space of a store in memory');
    return bigint ? new StatFs(space, BigInt) : new StatFs(space, (n) => n);
  };
  return ioTurn((): StatFs<number | bigint> | Promise<StatFs<number | bigint>> => {
    const there = withSyscall('statfs', path, () => statStrictOrNull(followedPath(path)));
    if (there === null) throw fsError('ENOENT', path, 'statfs');
    const space = storeSpace();
    return space instanceof Promise ? stillInFlight(space.then(shaped)) : shaped(space);
  }) as Promise<StatFs<number | bigint>>;
}

export function statfs(path: unknown, options: unknown = NUMBERS, callback?: unknown): void {
  const [o, done] = typeof options === 'function' ? [NUMBERS, options] : [options, callback];
  const cb = cbOf(done);
  const p = validatedPath(path);
  deliver(cb, statfsLater('fs.statfs', p, (o as StatFsOptions).bigint === true));
}

export const statfsPromise = {
  async statfs(path: unknown, options: unknown = NUMBERS): Promise<StatFs<number | bigint>> {
    const p = validatedPath(path);
    return statfsLater('fs.promises.statfs', p, (options as StatFsOptions).bigint === true);
  },
}.statfs;
