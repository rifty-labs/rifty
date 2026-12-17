import { NotImplementedError } from '@riftydev/io';
import type { Database, SqlJsStatic } from 'sql.js';

export type SqliteFileRequest = { path: string } & (
  | { op: 'open'; create: boolean; exclusive: boolean }
  | { op: 'truncate'; id: number; size: number }
  | { op: 'lock' | 'unlock'; id: number; level: number }
  | { op: 'reserved' | 'close'; id: number }
);

export interface SqliteFileHost {
  sleep(us: number): void;
  canonical(path: string): string;
  control(req: SqliteFileRequest): number;
  fs: {
    statSyncOrNull(path: string): { size?: number } | null;
    readFileRangeSync(path: string, position: number, length: number): Uint8Array;
    writeFileRangeSync(path: string, data: Uint8Array, position: number): number;
    rmSync(path: string, options: { force: boolean }): void;
    syncFile(path: string): Promise<void> | undefined;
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
  sqlite3_open_v2(path: number, out: number, flags: number, name: number): number;
  sqlite3_close_v2(db: number): number;
  malloc(n: number): number;
  free(p: number): void;
}

const CANTOPEN = 14;
const IOERR = 10;
const SHORT_READ = 522;
function sqliteError(message: string, errcode: number) {
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode, errstr: message });
}

// ADR-0615. Public wasm32 sqlite3_vfs v3 and sqlite3_io_methods v1 word slots.
// Keep unix for sql.js's private files and unnamed SQLite temporaries.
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
  const tempOpen = table?.get(word(unix + 6 * 4));
  const vfs = api.malloc(88);
  const io = api.malloc(52);
  const name = sql.stringToNewUTF8('rifty');
  bytes().copyWithin(vfs, unix, unix + 88);
  put(vfs + 12, 0); // pNext
  put(vfs + 16, name);
  put(io, 1); // No xShmMap. SQLite itself declines journal_mode=WAL.
  const files = new Map<number, { path: string; id: number }>();
  const file = (p: number) => files.get(p)!;
  let failure: unknown;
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
  function sync(path: string) {
    if (fs.syncFile(path) !== undefined) throw Error('SQLite requires synchronous fsync');
    return 0;
  }
  method(io, 1, 'ii', (p) => {
    const f = file(p);
    files.delete(p);
    return control({ ...f, op: 'close' });
  });
  method(io, 2, 'iiiij', (p, d, n, offset) => {
    const data = fs.readFileRangeSync(file(p).path, Number(offset), n);
    bytes().set(data, d);
    if (data.length === n) return 0;
    bytes().fill(0, d + data.length, d + n);
    return SHORT_READ;
  });
  method(io, 3, 'iiiij', (p, d, n, offset) => {
    const pos = Number(offset);
    return fs.writeFileRangeSync(file(p).path, bytes().subarray(d, d + n), pos) === pos + n
      ? 0
      : IOERR;
  });
  method(io, 4, 'iij', (p, size) => control({ ...file(p), op: 'truncate', size: Number(size) }));
  method(io, 5, 'iii', (p) => sync(file(p).path));
  method(io, 6, 'iii', (p, d) => {
    const size = fs.statSyncOrNull(file(p).path)?.size;
    if (size === undefined) return IOERR;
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
    if (!z) return tempOpen(unix, z, p, flags, out);
    const path = sql.UTF8ToString(z);
    if (flags & 256) {
      // MAIN_DB, including ATTACH
      const header = fs.statSyncOrNull(path)?.size ? fs.readFileRangeSync(path, 18, 2) : undefined;
      if (header?.includes(2) || fs.statSyncOrNull(`${path}-wal`))
        throw new NotImplementedError('node:sqlite WAL database');
    }
    const id = control({ op: 'open', path, create: !!(flags & 4), exclusive: !!(flags & 16) });
    files.set(p, { path, id });
    if (out) put(out, flags);
    put(p, io);
    return 0;
  });
  method(vfs, 7, 'iiii', (_, z) => {
    const path = sql.UTF8ToString(z);
    fs.rmSync(path, { force: false });
    return sync(path);
  });
  method(vfs, 8, 'iiiii', (_, z, mode, d) => {
    const stat = fs.statSyncOrNull(sql.UTF8ToString(z));
    put(d, Number(!!stat && (mode !== 0 || stat.size !== 0)));
    return 0;
  });
  method(vfs, 9, 'iiiii', (_, z, n, d) => {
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
  if (api.sqlite3_vfs_register(vfs, 0)) throw Error('SQLite VFS registration failed');

  return (path: string, readOnly: boolean): Database => {
    if (typeof path !== 'string' || path.includes('\0'))
      throw Object.assign(new TypeError('Invalid SQLite path'), { code: 'ERR_INVALID_ARG_TYPE' });
    // SQLite lets a URI replace even an explicitly named VFS with private MEMFS.
    const query = /^file:[^?#]*\?([^#]*)/.exec(path)?.[1];
    if (query && new URLSearchParams(query).has('vfs'))
      throw new NotImplementedError('node:sqlite URI VFS override');
    const z = sql.stringToNewUTF8(path);
    const out = api.malloc(4);
    failure = undefined;
    try {
      // SQLITE_OPEN_URI plus READONLY or READWRITE | CREATE. SQLite parses mode and escapes.
      const rc = api.sqlite3_open_v2(z, out, 0x40 | (readOnly ? 1 : 6), name);
      const ptr = word(out);
      if (rc) {
        if (ptr) api.sqlite3_close_v2(ptr);
        if (failure instanceof NotImplementedError) throw failure;
        throw sqliteError('unable to open database file', rc);
      }
      // sql.js 1.14.1 owns statement bookkeeping and unlinks its scratch file on close.
      // Exchange only its unopened-to-user C connection for the named VFS connection.
      const facade = new sql.Database();
      const db = facade as unknown as { db: number; handleError(rc: number): void };
      api.sqlite3_close_v2(db.db);
      db.db = ptr;
      sql._RegisterExtensionFunctions(ptr);
      const check = db.handleError.bind(db);
      db.handleError = (rc) => {
        if (rc === 5) throw sqliteError('database is locked', rc);
        if (rc === 8) throw sqliteError('attempt to write a readonly database', rc);
        try {
          check(rc);
        } catch (e) {
          throw Object.assign(e as Error, { code: 'ERR_SQLITE_ERROR', errcode: rc });
        }
      };
      return facade;
    } finally {
      api.free(out);
      api.free(z);
    }
  };
}
