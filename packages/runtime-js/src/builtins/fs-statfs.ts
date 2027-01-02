/**
 * `fs.statfs` / `fs.promises.statfs` (Node v24.16.0) over what the browser gives the site for the realm's
 * store (ADR-0443, correction 2026-12-29). No number for a store in memory: a named refusal.
 */
import { NotImplementedError } from '@riftydev/io';
import { type StoreSpace, storeSpace } from '@riftydev/vfs/internal';
import { readTwice, validatedPath } from './fs-arguments.ts';
import { cbOf, deliver } from './fs-callback.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { statStrictOrNull } from './fs-fd-sync.ts';
import { ioTurn, stillInFlight } from './fs-io-turn.ts';
import { followedPath } from './fs-path.ts';

/** The unit the counts are given in, `Stats.blksize`'s. */
const BLOCK = 4096;
const { floor, max } = Math;
// Load-time intrinsics, as in `fs-io-turn.ts`: a program may replace them.
const { BigInt, Promise: PromisePrimordial } = globalThis;

class StatFs {
  constructor(
    public type: number | bigint,
    public bsize: number | bigint,
    public frsize: number | bigint,
    public blocks: number | bigint,
    public bfree: number | bigint,
    public bavail: number | bigint,
    public files: number | bigint,
    public ffree: number | bigint,
  ) {}
}

type StatFsOptions = { bigint?: unknown };
const NUMBERS: StatFsOptions = { bigint: false };

function statfsLater(name: string, path: string, bigint: boolean): Promise<StatFs> {
  const shaped = (space: StoreSpace | null): StatFs => {
    if (space === null)
      throw new NotImplementedError(name, 'nothing measures the space of a store in memory');
    const as = (n: number): number | bigint => (bigint ? BigInt(n) : n);
    const blocks = as(floor(space.quota / BLOCK));
    const free = as(floor(max(0, space.quota - space.usage) / BLOCK));
    // 0 = undefined for this filesystem (statfs(2)): no browser tells its type or counts files.
    return new StatFs(as(0), as(BLOCK), as(BLOCK), blocks, free, free, as(0), as(0));
  };
  return ioTurn((): StatFs | Promise<StatFs> => {
    const there = withSyscall('statfs', path, () => statStrictOrNull(followedPath(path)));
    if (there === null) throw fsError('ENOENT', path, 'statfs');
    const space = storeSpace();
    if (!(space instanceof PromisePrimordial)) return shaped(space);
    // No own turn (B05): an estimate answers a task later, a `write` asked after it would overtake it more often.
    return stillInFlight((async () => shaped(await space))());
  }) as Promise<StatFs>;
}

export function statfs(path: unknown, options: unknown = NUMBERS, callback?: unknown): void {
  const [o, done] = typeof options === 'function' ? [NUMBERS, options] : [options, callback];
  const cb = cbOf(done);
  const p = validatedPath(path);
  // Twice, as Node: for the request, then for the call.
  const bigint = readTwice(o as Record<string, unknown>, 'bigint');
  deliver(cb, statfsLater('fs.statfs', p, bigint === true));
}

export const statfsPromise = {
  async statfs(path: unknown, options: unknown = NUMBERS): Promise<StatFs> {
    const p = validatedPath(path);
    return statfsLater('fs.promises.statfs', p, (options as StatFsOptions).bigint === true);
  },
}.statfs;
