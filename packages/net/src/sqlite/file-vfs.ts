import { NotImplementedError } from '@riftydev/io';
import { dateNow } from '@riftydev/io/internal';
import type { Database, SqlJsStatic } from 'sql.js';

export type SqliteFileRequest = { path: string } & (
  | { op: 'open'; create: boolean; exclusive: boolean }
  | { op: 'read'; id: number; offset: number; length: number }
  | { op: 'write'; id: number; offset: number; data: Uint8Array }
  | { op: 'delete' }
  | { op: 'truncate'; id: number; size: number }
  | { op: 'lock' | 'unlock'; id: number; level: number }
  | { op: 'size' | 'sync' | 'reserved' | 'close'; id: number }
);

export type SqliteReply<R> = R extends { op: 'read' } ? Uint8Array : number;

export interface SqliteFileHost {
  sleep(us: number): void;
  canonical(path: string): string;
  control<R extends SqliteFileRequest>(req: R): SqliteReply<R>;
  fs: {
    statSyncOrNull(path: string): { size?: number } | null;
    readFileRangeSync(path: string, position: number, length: number): Uint8Array;
  };
}

interface Extension extends SqlJsStatic {
  addFunction(fn: (...args: number[]) => number, sig: string): number;
  UTF8ToString(p: number): string;
  stringToNewUTF8(s: string): number;
  _RegisterExtensionFunctions(db: number): void;
}
interface Api extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  sqlite3_vfs_find(name: number): number;
  sqlite3_vfs_register(vfs: number, defaultVfs: number): number;
  sqlite3_vfs_unregister(vfs: number): number;
  sqlite3_open_v2(path: number, out: number, flags: number, name: number): number;
  sqlite3_close_v2(db: number): number;
  malloc(n: number): number;
  free(p: number): void;
}

interface Connection {
  db: number;
  handleError(rc: number): null;
}

const CANTOPEN = 14;
const IOERR = 10;
const SHORT_READ = 522;
const WAL_MAGIC = 'SQLite format 3\0';
// sqlite3_errstr, which the binary does not export.
const ERRSTR: Record<number, string> = {
  1: 'SQL logic error',
  3: 'access permission denied',
  4: 'query aborted',
  5: 'database is locked',
  6: 'database table is locked',
  7: 'out of memory',
  8: 'attempt to write a readonly database',
  9: 'interrupted',
  10: 'disk I/O error',
  11: 'database disk image is malformed',
  12: 'unknown operation',
  13: 'database or disk is full',
  14: 'unable to open database file',
  15: 'locking protocol',
  17: 'database schema has changed',
  18: 'string or blob too big',
  19: 'constraint failed',
  20: 'datatype mismatch',
  21: 'bad parameter or other API misuse',
  23: 'authorization denied',
  25: 'column index out of range',
  26: 'file is not a database',
};

/** `xCurrentTimeInt64`, in ms of the Julian day: Emscripten's own reads the program's `Date.now`. */
export function useMachineClock(engine: SqlJsStatic, exports: WebAssembly.Exports) {
  const { memory, sqlite3_vfs_find } = exports as Api;
  const now = (engine as Extension).addFunction((_, out) => {
    new DataView(memory.buffer).setBigInt64(out!, BigInt(dateNow()) + 210866760000000n, true);
    return 0;
  }, 'iii');
  new Uint32Array(memory.buffer)[sqlite3_vfs_find(0) / 4 + 18] = now;
}

// ADR-0615. Public wasm32 sqlite3_vfs v3 and sqlite3_io_methods v1 word slots.
// Ours is the only VFS SQLite can find, so no URI or ATTACH spelling reaches Emscripten's private
// filesystem. Its unix methods stay callable here, for sql.js's scratch file and unnamed temporaries.
export function registerFileVfs(
  engine: SqlJsStatic,
  exports: WebAssembly.Exports,
  host: SqliteFileHost,
) {
  const sql = engine as Extension;
  const api = exports as Api;
  const { fs, control } = host;
  const bytes = () => new Uint8Array(api.memory.buffer);
  const word = (p: number) => new Uint32Array(api.memory.buffer)[p / 4]!;
  const put = (p: number, n: number) => {
    new Uint32Array(api.memory.buffer)[p / 4] = n;
  };
  const unix = api.sqlite3_vfs_find(0);
  const table = Object.values(api).find((x) => x instanceof WebAssembly.Table);
  const unixOpen = table?.get(word(unix + 6 * 4));
  const unixFullPathname = table?.get(word(unix + 9 * 4));
  const vfs = api.malloc(88);
  const io = api.malloc(52);
  const name = sql.stringToNewUTF8('unix');
  bytes().copyWithin(vfs, unix, unix + 88);
  put(vfs + 12, 0); // pNext
  put(vfs + 16, name);
  put(io, 1); // No xShmMap. SQLite itself declines journal_mode=WAL.
  const files = new Map<number, { path: string; id: number }>();
  const file = (p: number) => files.get(p)!;
  let failure: unknown;
  let scratch = false;
  function method(struct: number, slot: number, sig: string, fn: (...args: number[]) => number) {
    put(
      struct + slot * 4,
      sql.addFunction((...args) => {
        try {
          return fn(...args);
        } catch (error) {
          // Never unwind JS through SQLite while it owns locks.
          failure = error;
          return struct === vfs && (slot === 6 || slot === 9) ? CANTOPEN : IOERR;
        }
      }, sig),
    );
  }
  method(io, 1, 'ii', (p) => {
    const f = file(p);
    files.delete(p);
    return control({ ...f, op: 'close' });
  });
  method(io, 2, 'iiiij', (p, d, n, offset) => {
    const data = control({ ...file(p), op: 'read', offset: Number(offset), length: n });
    bytes().set(data, d);
    if (data.length === n) return 0;
    bytes().fill(0, d + data.length, d + n);
    return SHORT_READ;
  });
  method(io, 3, 'iiiij', (p, d, n, offset) => {
    const pos = Number(offset);
    return control({ ...file(p), op: 'write', data: bytes().subarray(d, d + n), offset: pos }) ===
      pos + n
      ? 0
      : IOERR;
  });
  method(io, 4, 'iij', (p, size) => control({ ...file(p), op: 'truncate', size: Number(size) }));
  method(io, 5, 'iii', (p) => control({ ...file(p), op: 'sync' }));
  method(io, 6, 'iii', (p, d) => {
    const size = control({ ...file(p), op: 'size' });
    new DataView(api.memory.buffer).setBigInt64(d, BigInt(size), true);
    return 0;
  });
  method(io, 7, 'iii', (p, level) => control({ ...file(p), op: 'lock', level }));
  method(io, 8, 'iii', (p, level) => control({ ...file(p), op: 'unlock', level }));
  method(io, 9, 'iii', (p, d) => {
    put(d, control({ ...file(p), op: 'reserved' }));
    return 0;
  });
  method(io, 10, 'iiii', () => 12); // SQLITE_NOTFOUND: no optional file controls
  method(io, 11, 'ii', () => 512); // sector size
  method(io, 12, 'ii', () => 0); // no atomic write guarantees
  method(vfs, 6, 'iiiiii', (_, z, p, flags, out) => {
    if (!z || scratch) return unixOpen(unix, z, p, flags, out);
    const path = sql.UTF8ToString(z);
    if (flags & 256) {
      // MAIN_DB, including ATTACH
      const header = fs.statSyncOrNull(path)?.size ? fs.readFileRangeSync(path, 0, 20) : undefined;
      const wal =
        header?.includes(2, 18) &&
        new TextDecoder('latin1').decode(header.subarray(0, 16)) === WAL_MAGIC;
      if (wal || fs.statSyncOrNull(`${path}-wal`))
        throw new NotImplementedError('node:sqlite WAL database');
    }
    const id = control({ op: 'open', path, create: !!(flags & 4), exclusive: !!(flags & 16) });
    files.set(p, { path, id });
    if (out) put(out, flags);
    put(p, io);
    return 0;
  });
  method(vfs, 7, 'iiii', (_, z) => control({ op: 'delete', path: sql.UTF8ToString(z) }));
  method(vfs, 8, 'iiiii', (_, z, mode, d) => {
    const stat = fs.statSyncOrNull(sql.UTF8ToString(z));
    put(d, Number(!!stat && (mode !== 0 || stat.size !== 0)));
    return 0;
  });
  method(vfs, 9, 'iiiii', (_, z, n, d) => {
    if (scratch) return unixFullPathname(unix, z, n, d);
    const path = host.canonical(sql.UTF8ToString(z));
    const data = new TextEncoder().encode(`${path}\0`);
    if (data.length > n) return CANTOPEN;
    bytes().set(data, d);
    return 0;
  });
  method(vfs, 15, 'iii', (_, us) => {
    host.sleep(us);
    return us;
  });
  for (let p = unix; p; p = api.sqlite3_vfs_find(0))
    if (api.sqlite3_vfs_unregister(p)) throw Error('SQLite VFS removal failed');
  if (api.sqlite3_vfs_register(vfs, 1)) throw Error('SQLite VFS registration failed');

  // sql.js reads the message of the connection. A refusal of ours outranks SQLite's CANTOPEN.
  const fail = (ptr: number, rc: number): never => {
    const cause = failure;
    failure = undefined;
    if (cause instanceof NotImplementedError) throw cause;
    try {
      (sql.Database.prototype as unknown as Connection).handleError.call({ db: ptr }, rc);
    } catch (e) {
      const errstr = ERRSTR[rc];
      throw Object.assign(e as Error, {
        code: 'ERR_SQLITE_ERROR',
        errcode: rc,
        ...(errstr && { errstr }),
      });
    }
    throw Error(`SQLite error ${rc}`);
  };

  return (path: string, readOnly: boolean): Database => {
    if (typeof path !== 'string' || path.includes('\0'))
      throw Object.assign(new TypeError('Invalid SQLite path'), { code: 'ERR_INVALID_ARG_TYPE' });
    const z = sql.stringToNewUTF8(path);
    const out = api.malloc(4);
    failure = undefined;
    try {
      // SQLITE_OPEN_URI plus READONLY or READWRITE | CREATE. SQLite parses mode, vfs and escapes.
      const rc = api.sqlite3_open_v2(z, out, 0x40 | (readOnly ? 1 : 6), 0);
      const ptr = word(out);
      if (rc) {
        try {
          fail(ptr, rc);
        } finally {
          api.sqlite3_close_v2(ptr);
        }
      }
      // sql.js 1.14.1 owns statement bookkeeping and unlinks its scratch file on close.
      // Exchange only its unopened-to-user C connection for the guest one.
      let facade: Database;
      scratch = true;
      try {
        facade = new sql.Database();
      } finally {
        scratch = false;
      }
      const db = facade as unknown as Connection;
      api.sqlite3_close_v2(db.db);
      db.db = ptr;
      sql._RegisterExtensionFunctions(ptr);
      db.handleError = (rc) => (rc ? fail(ptr, rc) : null);
      return facade;
    } finally {
      api.free(out);
      api.free(z);
    }
  };
}
