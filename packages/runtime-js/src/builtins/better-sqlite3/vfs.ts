/** What `tools/publishing/better-sqlite3/vfs.c` imports: SQLite's VFS over the host's files (ADR-0615, ADR-0743). */
import { NotImplementedError } from '@riftydev/io';
import type { SqliteFileHost } from './file-host.ts';

const OK = 0;
const IOERR = 10;
const CANTOPEN = 14;
const SHORT_READ = 522;
const IOERR_WRITE = 778;
const IOERR_FSYNC = 1034;
const IOERR_TRUNCATE = 1546;
const IOERR_DELETE = 2570;
const CREATE = 0x4;
const EXCLUSIVE = 0x10;
const MAIN_DB = 0x100;
/** Of a database file's header: its write version in WAL mode. */
const WAL = 2;

export interface Vfs {
  readonly imports: Record<string, (...args: number[]) => unknown>;
  /** The refusal behind the last SQLite error, if one of ours; asked for once. */
  refusal(): NotImplementedError | undefined;
}

export function createVfs(host: SqliteFileHost, memory: () => WebAssembly.Memory): Vfs {
  const { fs, control } = host;
  const files = new Map<number, { path: string; id: number }>();
  let last = 0;
  let refused: NotImplementedError | undefined;
  const bytes = () => new Uint8Array(memory().buffer);
  const text = (at: number): string => {
    const all = bytes();
    return new TextDecoder().decode(all.slice(at, all.indexOf(0, at)));
  };
  const file = (id: number) => files.get(id) as { path: string; id: number };
  /** Never unwinds JavaScript through SQLite while it holds a lock. */
  const coded =
    (failed: number, run: (...args: number[]) => number) =>
    (...args: number[]): number => {
      try {
        return run(...args);
      } catch (error) {
        if (error instanceof NotImplementedError) refused = error;
        return failed;
      }
    };
  function refuseWal(path: string): void {
    const header = fs.statSyncOrNull(path)?.size ? fs.readFileRangeSync(path, 0, 20) : undefined;
    if (header?.[18] !== WAL && !fs.statSyncOrNull(`${path}-wal`)) return;
    throw new NotImplementedError(
      'better-sqlite3.wal',
      `${path} is in WAL mode, which needs shared memory; in Node: PRAGMA journal_mode = DELETE`,
    );
  }
  return {
    refusal() {
      const error = refused;
      refused = undefined;
      return error;
    },
    imports: {
      open: coded(CANTOPEN, (name, flags = 0, out = 0) => {
        const path = text(name as number);
        if (flags & MAIN_DB) refuseWal(path);
        const create = (flags & CREATE) !== 0;
        const id = control({ op: 'open', path, create, exclusive: (flags & EXCLUSIVE) !== 0 });
        files.set(++last, { path, id });
        new Int32Array(memory().buffer)[out >> 2] = last;
        return OK;
      }),
      close: coded(IOERR, (id) => {
        const closing = file(id as number);
        files.delete(id as number);
        return control({ ...closing, op: 'close' });
      }),
      read: coded(IOERR, (id, to = 0, length = 0, offset = 0) => {
        const data = control({ ...file(id as number), op: 'read', offset, length });
        bytes().set(data, to);
        if (data.length === length) return OK;
        bytes().fill(0, to + data.length, to + length);
        return SHORT_READ;
      }),
      write: coded(IOERR_WRITE, (id, from = 0, length = 0, offset = 0) => {
        const data = bytes().subarray(from, from + length);
        const end = control({ ...file(id as number), op: 'write', data, offset });
        return end === offset + length ? OK : IOERR_WRITE;
      }),
      truncate: coded(IOERR_TRUNCATE, (id, size = 0) =>
        control({ ...file(id as number), op: 'truncate', size }),
      ),
      sync: coded(IOERR_FSYNC, (id) => control({ ...file(id as number), op: 'sync' })),
      size: coded(-1, (id) => control({ ...file(id as number), op: 'size' })),
      lock: coded(IOERR, (id, level = 0) => control({ ...file(id as number), op: 'lock', level })),
      unlock: coded(IOERR, (id, level = 0) =>
        control({ ...file(id as number), op: 'unlock', level }),
      ),
      reserved: coded(0, (id) => control({ ...file(id as number), op: 'reserved' })),
      remove: coded(IOERR_DELETE, (name) => control({ op: 'delete', path: text(name as number) })),
      access: coded(0, (name, mode) => {
        const stat = fs.statSyncOrNull(text(name as number));
        return Number(stat !== null && (mode !== 0 || stat.size !== 0));
      }),
      full: coded(CANTOPEN, (name, room = 0, to = 0) => {
        const path = new TextEncoder().encode(`${host.canonical(text(name as number))}\0`);
        if (path.length > room) return CANTOPEN;
        bytes().set(path, to);
        return OK;
      }),
      sleep: (us) => host.sleep(us as number),
      random(to = 0, length = 0) {
        for (let at = 0; at < length; at += 65_536)
          bytes().set(
            crypto.getRandomValues(new Uint8Array(Math.min(65_536, length - at))),
            to + at,
          );
      },
      now: () => Date.now(),
    },
  };
}
