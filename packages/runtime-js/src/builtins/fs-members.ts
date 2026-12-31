/**
 * `node:fs` / `node:fs/promises` members past `fs.ts`'s, so the export list is Node v24.16.0's (Linux): each
 * real over what the VFS answers, or a named refusal (`NotImplementedError`), never `undefined`. Parity:
 * `fs/module-export-list`.
 */
import { NotImplementedError, loadBuiltin } from '@riftydev/io';
import { isDate } from '@riftydev/io/internal';
import { invalidArgType } from '../internal/node-received.ts';
import { kCustomPromisifyArgs } from '../internal/promisify-args.ts';
import { at, validatedPath } from './fs-arguments.ts';
import { cbOf, deliver } from './fs-callback.ts';
import { type CpOptions, copyPaths } from './fs-cp/index.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { statStrictOrNull } from './fs-fd-sync.ts';
import { ioTurn } from './fs-io-turn.ts';
import { setLinkTimes } from './fs-links.ts';
import { chmodPromise, chownPromise } from './fs-modes.ts';
import { followedPath, pathToString } from './fs-path.ts';
import { statfsPromise } from './fs-statfs.ts';
import { setTimes, timeOf } from './fs-times.ts';
import { hold } from './host-async-hold.ts';
import { newGlob } from './node-glob/index.ts';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';

// A program may put a clock of its own over it later.
const { now } = Date;

const MODES = 'only path-based chown of the guest account is supported';
const refuse = (name: string, why?: string) =>
  ({
    [name.slice(name.lastIndexOf('.') + 1)](..._args: unknown[]): never {
      throw new NotImplementedError(name, why);
    },
  })[name.slice(name.lastIndexOf('.') + 1)] as (...args: unknown[]) => never;
const refuseAsync = (name: string, why?: string) =>
  ({
    async [name.slice(name.lastIndexOf('.') + 1)](..._args: unknown[]): Promise<never> {
      throw new NotImplementedError(name, why);
    },
  })[name.slice(name.lastIndexOf('.') + 1)] as (...args: unknown[]) => Promise<never>;

export { chmod, chmodSync, fchmod, fchmodSync } from './fs-modes.ts';
export { chown, chownSync } from './fs-modes.ts';
export const fchown = refuse('fs.fchown', MODES);
export const fchownSync = refuse('fs.fchownSync', MODES);
export const lchown = refuse('fs.lchown', MODES);
export const lchownSync = refuse('fs.lchownSync', MODES);
export { statfs } from './fs-statfs.ts';

// TODO(backlog: runtime-js/fs-filehandle-named-gaps)
/** Node 24's experimental `Utf8Stream` (a SonicBoom port): a named gap, constructed or called. */
export function Utf8Stream(): never {
  throw new NotImplementedError('fs.Utf8Stream');
}

/** Node's C++ check of `access`'s mode (its texts, no `code` suffix); `null`/`undefined` = `F_OK`. */
function accessMode(mode: unknown): number {
  if (mode === undefined || mode === null) return 0;
  const fail = (E: ErrorConstructor, message: string, code: string) =>
    Object.assign(new E(message), { code });
  if (typeof mode !== 'number')
    throw fail(TypeError, 'mode must be int32 or null/undefined', 'ERR_INVALID_ARG_TYPE');
  if (Number.isNaN(mode)) throw fail(RangeError, 'mode is out of range', 'ERR_OUT_OF_RANGE');
  if (mode < 0 || mode > 7)
    throw fail(RangeError, 'mode is out of range: >= 0 && <= 7', 'ERR_OUT_OF_RANGE');
  return Math.trunc(mode);
}

/** `access`'s checks at the call (path, then mode); the returned probe is the operation. */
export function accessProbe(path: unknown, mode: unknown): () => void {
  const p = validatedPath(path);
  const wanted = accessMode(mode);
  return () => {
    // Strict probe: access through a file is ENOTDIR (Node), never ENOENT. Every file is the process's
    // own: the owner's bits answer (ADR-0596).
    const st = withSyscall('access', p, () => statStrictOrNull(followedPath(p)));
    if (st === null) throw fsError('ENOENT', pathToString(p), 'access');
    if ((wanted & ~(((st.mode ?? 0) >> 6) & 7)) !== 0) throw fsError('EACCES', p, 'access');
  };
}

export function accessSync(path: unknown, mode?: unknown): void {
  accessProbe(path, mode)();
}

function setTimesLater(
  syscall: string,
  path: unknown,
  atime: unknown,
  mtime: unknown,
  cb: unknown,
) {
  const done = cbOf(cb);
  const r = at.utimes(path, atime, mtime);
  deliver(
    done,
    ioTurn(() => withSyscall(syscall, r.path, () => setTimes(followedPath(r.path), r.times))),
    true,
  );
}
export function utimes(path: unknown, atime: unknown, mtime: unknown, cb?: unknown): void {
  setTimesLater('utime', path, atime, mtime, cb);
}
export function lutimes(path: unknown, atime: unknown, mtime: unknown, cb?: unknown): void {
  const done = cbOf(cb);
  const r = at.utimes(path, atime, mtime);
  deliver(
    done,
    ioTurn(() => setLinkTimes(r.path, { atime: r.times[0], mtime: r.times[1] })),
    true,
  );
}

export function cp(src: unknown, dest: unknown, options: unknown, cb?: unknown): void {
  const [o, done] = typeof options === 'function' ? [undefined, options] : [options, cb];
  const callback = cbOf(done);
  const r = at.cp(src, dest, o);
  deliver(
    callback,
    ioTurn(() => copyPaths()(r.src, r.dest, r.options as CpOptions, true)),
    true,
  );
}

export function glob(pattern: unknown, options: unknown, callback?: unknown): void {
  const [o, done] = typeof options === 'function' ? [undefined, options] : [options, callback];
  const cb = cbOf(done) as unknown as (error: unknown, found?: unknown[]) => unknown;
  const owner = sameRealmCallbacks();
  const call: typeof cb = owner ? (...args) => owner.invoke(() => cb(...args)) : cb;
  // As Node: a throw in the callback is an unhandled rejection; a same-realm child's, its uncaught exception.
  // Its steps ask of the realm: a same-realm child's loop waits for the whole of it (B04).
  const all = allOf(newGlob(pattern, o).glob());
  (owner ? hold(all, false, owner) : all).then((found) => call(null, found), call);
}
/**
 * `fs.promises.glob` of the process `ownerOf` names: a same-realm child's loop waits for each step.
 * A method: a bundler renames a function called as this module's `glob` is, and its `name` shows.
 */
export const globOf = (ownerOf?: () => SameRealmCallbacks | undefined) =>
  ({
    async *glob(pattern: unknown, options?: unknown): AsyncGenerator<unknown, void, unknown> {
      const found = newGlob(pattern, options).glob() as AsyncGenerator<unknown, void, unknown>;
      const owner = ownerOf?.();
      if (owner) {
        const next = found.next.bind(found);
        found.next = () => hold(next(), false, owner);
      }
      yield* found;
    },
  }).glob;
/** `ArrayFromAsync`, which Chromium 108 lacks. */
async function allOf(found: AsyncIterable<unknown>): Promise<unknown[]> {
  const all: unknown[] = [];
  for await (const one of found) all.push(one);
  return all;
}
export function globSync(pattern: unknown, options?: unknown): unknown[] {
  return newGlob(pattern, options).globSync();
}

/** Node's `toUnixTimestamp` (`fs._toUnixTimestamp`): a time in seconds. */
export function _toUnixTimestamp(time: unknown, name = 'time'): number {
  // biome-ignore lint/suspicious/noDoubleEquals: Node's own test, `+time == time`.
  if (typeof time === 'string' && +time == (time as unknown as number)) return +time;
  if (typeof time === 'number' && Number.isFinite(time)) return time < 0 ? now() / 1000 : time;
  if (isDate(time)) return timeOf(time) / 1000;
  throw invalidArgType(`"${name}" argument`, 'an instance of Date or an Time in seconds', time);
}

export const promisesMembers = {
  chmod: chmodPromise,
  chown: chownPromise,
  lchown: refuseAsync('fs.promises.lchown', MODES),
  /** Linux: Node itself refuses it (no `O_SYMLINK`). */
  async lchmod(_path: unknown, _mode: unknown): Promise<never> {
    throw Object.assign(new Error('The lchmod() method is not implemented'), {
      code: 'ERR_METHOD_NOT_IMPLEMENTED',
    });
  },
  glob: globOf(),
  statfs: statfsPromise,
  // TODO(backlog: runtime-js/fs-filehandle-named-gaps)
  watch: refuse(
    'fs.promises.watch',
    "Node's async watch iterates its own FSEvent handle; rifty's fs.watch has no such engine",
  ),
};

let accessConstantWarned = false;
type Fs = Record<string, unknown>;

/**
 * Node's descriptors (`lib/fs.js`): `constants` read-only; `promises`, `Utf8Stream` getters; the four stream
 * class names getters with setters, each its own binding; `F_OK`…`X_OK` deprecated hidden getters (DEP0176,
 * one warning for the four).
 */
export function shapeAsNode(fs: Fs, constants: Readonly<Record<string, number>>): void {
  const hidden = { enumerable: true, configurable: true } as const;
  for (const [fn, names] of [
    [fs.read, ['bytesRead', 'buffer']],
    [fs.write, ['bytesWritten', 'buffer']],
  ] as const)
    Object.defineProperty(fn, kCustomPromisifyArgs, { value: names, enumerable: false });
  Object.defineProperty(fs, 'constants', { writable: false, configurable: false });
  const { promises, Utf8Stream: utf8Stream } = fs;
  Object.defineProperty(fs, 'promises', { ...hidden, get: () => promises });
  Object.defineProperty(fs, 'Utf8Stream', { ...hidden, get: () => utf8Stream });
  for (const name of ['ReadStream', 'WriteStream', 'FileReadStream', 'FileWriteStream']) {
    let value = fs[name];
    Object.defineProperty(fs, name, {
      ...hidden,
      get: () => value,
      set: (next: unknown) => {
        value = next;
      },
    });
  }
  for (const name of ['F_OK', 'R_OK', 'W_OK', 'X_OK']) {
    Object.defineProperty(fs, name, {
      enumerable: false,
      configurable: false,
      get() {
        if (!accessConstantWarned) {
          accessConstantWarned = true;
          const process = loadBuiltin('process') as unknown as {
            emitWarning: (...a: string[]) => void;
          };
          process.emitWarning(
            `fs.${name} is deprecated, use fs.constants.${name} instead`,
            'DeprecationWarning',
            'DEP0176',
          );
        }
        return constants[name];
      },
    });
  }
}
