/**
 * `node:fs` members for permission bits (ADR-0596): `chmod`/`fchmod` (sync, callback, promise); `access`
 * reads the owner's bits (`fs-members.ts`). Bits are carried and reported; no operation enforces them
 * (compat ⚠️). Parity: fs/chmod-family, fs/access-modes.
 */
import { NotImplementedError } from '@riftydev/io';
import { invalidArgType, outOfRange } from '../internal/node-received.ts';
import { validatedPath } from './fs-arguments.ts';
import { cbOf, deliver } from './fs-callback.ts';
import { fsError, withSyscall } from './fs-errors.ts';
import { fdTable, onFdFile } from './fs-fd.ts';
import { ioTurn, rejected } from './fs-io-turn.ts';
import { followedPath, linked } from './fs-path.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { RIFTY_ACCOUNT } from './machine-identity.ts';
import { parseFileMode } from './process-umask.ts';

/** A promise form: the call's checks reject, the operation runs in its turn. */
function promised(parse: () => () => void): Promise<void> {
  let run: () => void;
  try {
    run = parse();
  } catch (error) {
    return rejected(error);
  }
  return ioTurn(run);
}

function chmodAt(path: unknown, mode: unknown): () => void {
  const p = validatedPath(path);
  const bits = parseFileMode(mode, 'mode');
  return () => withSyscall('chmod', p, () => syncMirror().chmodSync(followedPath(p), bits));
}

/** Node's `validateInt32(fd, 'fd', 0)`. */
function fdOf(fd: unknown): number {
  if (typeof fd !== 'number') throw invalidArgType('"fd" argument', 'of type number', fd);
  if (!Number.isInteger(fd)) throw outOfRange('fd', 'an integer', fd);
  if (fd < 0 || fd > 2147483647) throw outOfRange('fd', '>= 0 && <= 2147483647', fd);
  return fd;
}

function fchmodAt(fd: unknown, mode: unknown): () => void {
  const n = fdOf(fd);
  const bits = parseFileMode(mode, 'mode');
  return () => {
    const record = fdTable.get(n);
    if (!record) throw fsError('EBADF', undefined, 'fchmod');
    onFdFile(record, 'fchmod', (path) => syncMirror().chmodSync(path, bits));
  };
}

export function chmodSync(path: unknown, mode: unknown): void {
  chmodAt(path, mode)();
}
export function chmod(path: unknown, mode: unknown, cb: unknown): void {
  const done = cbOf(cb);
  deliver(done, ioTurn(chmodAt(path, mode)), true);
}
export function fchmodSync(fd: unknown, mode: unknown): void {
  fchmodAt(fd, mode)();
}
export function fchmod(fd: unknown, mode: unknown, cb: unknown): void {
  const done = cbOf(cb);
  deliver(done, ioTurn(fchmodAt(fd, mode)), true);
}

/** `fs.promises.chmod`. (`promises.lchmod`: Linux Node refuses it, `fs-members.ts`.) */
export const chmodPromise = (path: unknown, mode: unknown): Promise<void> =>
  promised(() => chmodAt(path, mode));

function ownerId(value: unknown, name: 'uid' | 'gid'): number {
  if (typeof value !== 'number')
    throw invalidArgType(`"${name}" argument`, 'of type number', value);
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value);
  if (value < -1 || value > 0xffffffff) throw outOfRange(name, '>= -1 && <= 4294967295', value);
  // Both become (uid_t)-1 / (gid_t)-1 at the syscall.
  return value === -1 || value === 0xffffffff ? RIFTY_ACCOUNT[name] : value;
}

function chownAt(path: unknown, uid: unknown, gid: unknown): () => void {
  const p = validatedPath(path);
  const user = ownerId(uid, 'uid');
  const group = ownerId(gid, 'gid');
  return () =>
    withSyscall('chown', p, () => {
      const target = followedPath(p);
      if (user !== RIFTY_ACCOUNT.uid || group !== RIFTY_ACCOUNT.gid) {
        syncMirror().statSync(target);
        throw new NotImplementedError('fs.chown', 'cannot change the guest owner or group');
      }
      linked().retainOwnerSync(target);
    });
}

export function chownSync(path: unknown, uid: unknown, gid: unknown): void {
  chownAt(path, uid, gid)();
}
export function chown(path: unknown, uid: unknown, gid: unknown, cb: unknown): void {
  const done = cbOf(cb);
  deliver(done, ioTurn(chownAt(path, uid, gid)), true);
}
export function chownPromise(path: unknown, uid: unknown, gid: unknown): Promise<void> {
  return promised(() => chownAt(path, uid, gid));
}
