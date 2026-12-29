/**
 * Loaded before a test file of `better-sqlite3`: every `.node` is rifty's addon (ADR-0743) over the production
 * host and lock table; the owner's store is this machine's files, where the tests look too.
 */
import fs from 'node:fs';
import Module from 'node:module';
import { registerBuiltins } from '@riftydev/io';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { type FsStat, type FsSync, VfsError } from '@riftydev/vfs';
import { setSyncMirror } from '@riftydev/vfs/internal';
import { installSqliteFiles } from '../../../src/glue/sqlite-files.ts';
import { installSqliteOwner, sqliteCall } from '../../../src/glue/sqlite-owner.ts';

const statOf = (stat: fs.Stats): FsStat =>
  ({
    isFile: stat.isFile(),
    isDirectory: stat.isDirectory(),
    isSymbolicLink: stat.isSymbolicLink(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    metadata: { ino: stat.ino },
  }) as unknown as FsStat;
/** A miss, as a store tells it. */
function known(path: string, stat: fs.Stats | undefined): FsStat {
  if (!stat) throw new VfsError('ENOENT', path);
  return statOf(stat);
}
function at<T>(path: string, flags: string, run: (fd: number) => T): T {
  const fd = fs.openSync(path, flags);
  try {
    return run(fd);
  } finally {
    fs.closeSync(fd);
  }
}
const store = {
  existsSync: fs.existsSync,
  statSync: (path) => known(path, fs.statSync(path, { throwIfNoEntry: false })),
  lstatSync: (path) => known(path, fs.lstatSync(path, { throwIfNoEntry: false })),
  statSyncOrNull(path) {
    const stat = fs.statSync(path, { throwIfNoEntry: false });
    return stat ? statOf(stat) : null;
  },
  readlinkSync: (path) => fs.readlinkSync(path),
  readFileRangeSync: (path, position, length) =>
    at(path, 'r', (fd) => {
      const bytes = new Uint8Array(length);
      return bytes.subarray(0, fs.readSync(fd, bytes, 0, length, position));
    }),
  writeFileSync: (path, data) => fs.writeFileSync(path, data),
  writeFileRangeSync: (path, data, position) =>
    at(path, 'r+', (fd) => (position ?? 0) + fs.writeSync(fd, data, 0, data.length, position)),
  rmSync: (path, options) => fs.rmSync(path, options),
  syncFile: () => undefined,
} as Partial<FsSync> as FsSync;

Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
const owner = new SyncRpcDispatcher();
installSqliteOwner(owner, () => store);
setSyncMirror(store);
const caller = owner.attach(createSabRing().ring);
installSqliteFiles(
  sqliteCall({
    call: (method, payload) => owner.dispatch({ method, payload }, caller),
    callBinary: (method, payload) => owner.dispatch({ binary: true, method, payload }, caller),
  }),
);
registerBuiltins([baseBuiltins]);
const addon = baseBuiltins.builtins['rifty:better-sqlite3'] as () => object;
type Extensions = Record<string, (module: { exports: unknown }) => void>;
// A file loaded is an addon of its own, as in Node.
(Module as unknown as { _extensions: Extensions })._extensions['.node'] = (module) => {
  module.exports = addon();
};
