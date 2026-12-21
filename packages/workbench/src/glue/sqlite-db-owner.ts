import type { SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import { DatabaseSync } from '@riftydev/net/sqlite/database-sync';
import {
  type SqliteFileRequest,
  type SqliteRemoteRow,
  type SqliteReply,
  ensureSqliteEngineFromProvider,
  setSqliteFileHost,
} from '@riftydev/net/sqlite/engine';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { guardVfsMutations, normalizePath } from '@riftydev/vfs/internal';
import { decodeSqliteDbFrame, encodeSqliteDbFrame } from './sqlite-db-codec.ts';
import {
  type ParsedKvSelect,
  SQLITE_DB_METHOD,
  type SqliteDbReply,
  type SqliteDbRequest,
  type SqliteKvSnapshot,
  parseSimpleKvSelect,
  serializeSqliteError,
} from './sqlite-db-protocol.ts';
import type { SqliteOwnerTable } from './sqlite-owner.ts';

type StatementSync = ReturnType<DatabaseSync['prepare']>;

export { SQLITE_DB_METHOD };

const BUSY_TIMEOUT_ANY_RE = /PRAGMA\s+busy_timeout\s*=\s*(-?\d+)/gi;
const READ_ONLY_EXEC_RE = /^\s*(SELECT\b|PRAGMA\s+[A-Za-z0-9_]+\s*;?\s*$)/i;
const MAX_SNAPSHOT_ROWS = 2048;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const MAX_OWNER_SNAPSHOT_CACHE = 16;

interface PreparedEntry {
  readonly stmt: StatementSync;
  readonly kv: ParsedKvSelect | null;
}

interface OwnerDbEntry {
  readonly db: DatabaseSync;
  readonly path: string;
  readonly readOnly: boolean;
  readonly signal: AbortSignal;
  readonly stmts: Map<number, PreparedEntry>;
  readonly iters: Map<number, IterableIterator<SqliteRemoteRow>>;
  readonly cleanup: () => void;
}

export interface InstallSqliteDbOwnerOptions {
  readonly guard?: VfsMutationGuard;
  readonly isPrivatePath?: (ownerPath: string) => boolean;
  readonly assertActiveProject?: () => void;
}

/** Wrap a child VFS guard so direct `fs.*` mutations to opened SQLite paths bump the shared epoch. */
export function wrapGuardWithSqliteEpoch(
  guard: VfsMutationGuard,
  table: SqliteOwnerTable,
): VfsMutationGuard {
  return <T>(
    intents: Parameters<VfsMutationGuard>[0],
    apply: () => T | Promise<T>,
  ): T | Promise<T> => {
    const result = guard(intents, apply);
    if (table.openedPaths.size === 0) return result;
    let touchesSqlite = false;
    for (const intent of intents) {
      const paths = 'path' in intent ? [intent.path] : [intent.sourcePath, intent.targetPath];
      for (const p of paths) {
        for (const dbPath of table.openedPaths) {
          if (p === dbPath || dbPath.startsWith(`${p}/`) || p.startsWith(`${dbPath}/`)) {
            touchesSqlite = true;
            break;
          }
        }
        if (touchesSqlite) break;
      }
      if (touchesSqlite) break;
    }
    if (!touchesSqlite) return result;
    if (result && typeof (result as Promise<T>).then === 'function') {
      return (result as Promise<T>).then((v) => {
        table.bumpEpoch();
        return v;
      });
    }
    table.bumpEpoch();
    return result;
  };
}

function estimateRowBytes(row: unknown): number {
  if (row === null || row === undefined) return 8;
  if (typeof row === 'string') return row.length * 2 + 16;
  if (typeof row === 'number' || typeof row === 'boolean') return 8;
  if (row instanceof Uint8Array) return row.byteLength + 16;
  if (Array.isArray(row)) {
    let total = 16;
    for (let i = 0; i < row.length; i++) total += estimateRowBytes(row[i]);
    return total;
  }
  if (typeof row === 'object') {
    let total = 32;
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
      total += k.length * 2 + estimateRowBytes(v);
    }
    return total;
  }
  return 16;
}

function buildKvSnapshot(
  db: DatabaseSync,
  kv: ParsedKvSelect,
  returnArrays: boolean,
  epoch: number,
): SqliteKvSnapshot | undefined {
  let colNames: string[] | null = null;
  if (!returnArrays) {
    const sampleStmt = db.prepare(`SELECT ${kv.selectExpr} FROM ${kv.tableName} LIMIT 1`);
    sampleStmt.setReturnArrays(false);
    const sample = sampleStmt.get();
    if (sample === undefined) {
      return { epoch, entries: [] };
    }
    colNames = Object.keys(sample as Record<string, unknown>);
  }
  const scanStmt = db.prepare(`SELECT ${kv.keyCol}, ${kv.selectExpr} FROM ${kv.tableName}`);
  scanStmt.setReturnArrays(true);
  const rows = scanStmt.all() as unknown[][];
  if (rows.length > MAX_SNAPSHOT_ROWS) return undefined;

  const seen = new Set<string>();
  const entries: [string, unknown][] = [];
  let bytes = 0;
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i]!;
    const key = raw[0];
    if (typeof key !== 'string' || seen.has(key)) return undefined;
    seen.add(key);
    let value: unknown;
    if (returnArrays) {
      value = raw.slice(1);
    } else {
      const obj: Record<string, unknown> = {};
      for (let c = 0; c < colNames!.length; c++) {
        obj[colNames![c]!] = raw[c + 1];
      }
      value = obj;
    }
    bytes += key.length * 2 + estimateRowBytes(value);
    if (bytes > MAX_SNAPSHOT_BYTES) return undefined;
    entries.push([key, value]);
  }
  return { epoch, entries };
}

/**
 * Owner-side single-engine SQLite host (`sqlite.db`).
 * Executes file-backed `DatabaseSync` operations directly in-process against the owner VFS,
 * shares the exact inode lock table and atomic write-epoch with `sqlite.file` (`installSqliteOwner`),
 * and caches compact KV snapshots for read-only equality lookups across workers.
 */
export function installSqliteDbOwner(
  dispatcher: SyncRpcDispatcher,
  getFs: () => FsSync,
  table: SqliteOwnerTable,
  options: InstallSqliteDbOwnerOptions = {},
): void {
  let hostInstalled = false;
  let activeSignal: AbortSignal | undefined;
  let activeSyncs: Promise<void>[] = [];
  const snapshotCache = new Map<string, SqliteKvSnapshot>();

  const ensureHost = () => {
    if (hostInstalled) return;
    hostInstalled = true;
    const { handles } = table;
    setSqliteFileHost({
      sleep() {
        // Owner never blocks inside SQLite busy handler; busy retries happen in the caller Worker.
      },
      canonical: (p) => p,
      fs: {
        statSyncOrNull: (p) => getFs().statSyncOrNull(p),
        readFileRangeSync: (p, pos, len) => getFs().readFileRangeSync(p, pos, len),
      },
      control<R extends SqliteFileRequest>(req: R): SqliteReply<R> {
        const signal = activeSignal;
        if (!signal || signal.aborted) throw new Error('SQLite caller has exited');
        const fs = getFs();
        const { path } = req;
        if (req.op === 'open') {
          table.openedPaths.add(path);
          const stat = fs.statSyncOrNull(path);
          if (!stat) {
            if (!req.create) throw new Error('Missing SQLite file');
            fs.writeFileSync(path, new Uint8Array());
            table.bumpEpoch();
          } else if (req.exclusive || !stat.isFile) {
            throw new Error('Cannot open SQLite file');
          }
          const ino = (stat ?? fs.statSync(path)).metadata?.ino;
          if (ino === undefined) throw new Error('SQLite requires file identity');
          const id = table.nextId();
          const close = () => {
            signal.removeEventListener('abort', close);
            handles.delete(id);
          };
          handles.set(id, { path, signal, ino, level: 0, close });
          signal.addEventListener('abort', close, { once: true });
          return id as SqliteReply<R>;
        }
        if (req.op === 'delete') {
          const stat = fs.lstatSync(path);
          if (stat.isDirectory || stat.metadata?.ino === undefined) {
            throw new Error('Cannot unlink SQLite journal');
          }
          fs.rmSync(path, { force: false });
          table.bumpEpoch();
          const p = fs.syncFile(path);
          if (p) activeSyncs.push(p);
          return 0 as SqliteReply<R>;
        }
        const file = handles.get(req.id);
        if (!file || file.path !== path || file.signal !== signal) {
          throw new Error('Unknown SQLite file');
        }
        const current = () => {
          const stat = fs.statSync(path);
          if (stat.metadata?.ino !== file.ino) throw new Error('SQLite file replaced');
          return stat;
        };
        switch (req.op) {
          case 'close':
            file.close();
            return 0 as SqliteReply<R>;
          case 'read':
            current();
            return fs.readFileRangeSync(path, req.offset, req.length) as SqliteReply<R>;
          case 'write': {
            current();
            const n = fs.writeFileRangeSync(path, req.data, req.offset);
            table.bumpEpoch();
            return n as SqliteReply<R>;
          }
          case 'size':
            return current().size as SqliteReply<R>;
          case 'sync': {
            current();
            const p = fs.syncFile(path);
            if (p) activeSyncs.push(p);
            return 0 as SqliteReply<R>;
          }
          case 'lock':
            current();
            return table.lock(file, req.level) as SqliteReply<R>;
          case 'reserved':
            current();
            for (const h of handles.values()) {
              if (h.ino === file.ino && h.level >= 2) return 1 as SqliteReply<R>;
            }
            return 0 as SqliteReply<R>;
          case 'unlock':
            if ((req.level !== 0 && req.level !== 1) || req.level > file.level) {
              throw new Error('Invalid SQLite unlock');
            }
            file.level = req.level;
            return 0 as SqliteReply<R>;
          case 'truncate': {
            const { size } = req;
            if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid SQLite truncate');
            const old = current().size;
            if (old === undefined) throw new Error('Missing SQLite size');
            if (size < old) fs.writeFileSync(path, fs.readFileRangeSync(path, 0, size));
            if (size > old) fs.writeFileRangeSync(path, new Uint8Array(1), size - 1);
            table.bumpEpoch();
            return 0 as SqliteReply<R>;
          }
          default:
            throw new Error('Invalid SQLite operation');
        }
      },
    });
  };

  const dbs = new Map<number, OwnerDbEntry>();
  let nextDbId = 0;
  let nextStmtId = 0;
  let nextIterId = 0;

  const runWithContext = <T>(
    signal: AbortSignal,
    fn: () => T,
  ): { value?: T; error?: unknown; syncs: Promise<void>[] } => {
    const prevSignal = activeSignal;
    const prevSyncs = activeSyncs;
    const syncs: Promise<void>[] = [];
    activeSignal = signal;
    activeSyncs = syncs;
    try {
      return { value: fn(), syncs };
    } catch (error) {
      return { error, syncs };
    } finally {
      activeSignal = prevSignal;
      activeSyncs = prevSyncs;
    }
  };

  const finishReply = (
    res: { value?: unknown; error?: unknown; syncs: Promise<void>[] },
    extra?: { busyTimeout?: number; epoch?: number; snapshot?: SqliteKvSnapshot },
  ): Uint8Array | Promise<Uint8Array> => {
    const encode = (): Uint8Array => {
      if (res.error !== undefined) {
        const { busy, error } = serializeSqliteError(res.error);
        return encodeSqliteDbFrame({ ok: false, busy, error } satisfies SqliteDbReply);
      }
      return encodeSqliteDbFrame({
        ok: true,
        value: res.value,
        ...(extra?.busyTimeout !== undefined ? { busyTimeout: extra.busyTimeout } : {}),
        ...(extra?.epoch !== undefined ? { epoch: extra.epoch } : {}),
        ...(extra?.snapshot !== undefined ? { snapshot: extra.snapshot } : {}),
      } satisfies SqliteDbReply);
    };
    if (res.syncs.length === 0) return encode();
    return Promise.all(res.syncs).then(encode, (err) => {
      const { busy, error } = serializeSqliteError(err);
      return encodeSqliteDbFrame({ ok: false, busy, error } satisfies SqliteDbReply);
    });
  };

  const runGuarded = (
    path: string,
    mutating: boolean,
    signal: AbortSignal,
    fn: () => { value?: unknown; error?: unknown; syncs: Promise<void>[] },
    extra?: () => { busyTimeout?: number } | undefined,
  ): Uint8Array | Promise<Uint8Array> => {
    if (!mutating || !options.guard) {
      return finishReply(fn(), extra?.());
    }
    if (options.isPrivatePath?.(path)) {
      options.assertActiveProject?.();
      return finishReply(fn(), extra?.());
    }
    const guarded = guardVfsMutations(
      options.guard,
      [
        { kind: 'write', path },
        { kind: 'write', path: `${path}-journal` },
      ],
      () => {
        signal.throwIfAborted();
        return fn();
      },
    );
    if (guarded && typeof (guarded as Promise<unknown>).then === 'function') {
      return (
        guarded as Promise<{ value?: unknown; error?: unknown; syncs: Promise<void>[] }>
      ).then((res) => finishReply(res, extra?.()));
    }
    return finishReply(
      guarded as { value?: unknown; error?: unknown; syncs: Promise<void>[] },
      extra?.(),
    );
  };

  const getOrBuildSnapshot = (
    entry: OwnerDbEntry,
    kv: ParsedKvSelect,
    returnArrays: boolean,
    epochBefore: number,
  ): SqliteKvSnapshot | undefined => {
    const stat = getFs().statSyncOrNull(entry.path);
    const ino = stat?.metadata?.ino;
    if (ino === undefined) return undefined;
    const key = `${entry.path}\0${ino}\0${kv.selectExpr}\0${kv.tableName}\0${kv.keyCol}\0${returnArrays ? 1 : 0}`;
    const cached = snapshotCache.get(key);
    if (cached && cached.epoch === epochBefore) {
      return cached;
    }
    const built = buildKvSnapshot(entry.db, kv, returnArrays, epochBefore);
    if (!built || table.currentEpoch() !== epochBefore) return undefined;
    if (snapshotCache.size >= MAX_OWNER_SNAPSHOT_CACHE) {
      const oldest = snapshotCache.keys().next().value;
      if (oldest !== undefined) snapshotCache.delete(oldest);
    }
    snapshotCache.set(key, built);
    return built;
  };

  const handler = (
    raw: unknown,
    caller?: SyncRpcCallerContext,
  ): Uint8Array | Promise<Uint8Array> => {
    const req = raw as SqliteDbRequest;
    if (caller?.detached?.aborted && req?.op === 'close') {
      return encodeSqliteDbFrame({ ok: true } satisfies SqliteDbReply);
    }
    if (
      !caller?.detached ||
      caller.detached.aborted ||
      (req?.op !== 'close' && caller.canResume?.() === false)
    ) {
      return encodeSqliteDbFrame({
        ok: false,
        error: { name: 'Error', message: 'SQLite caller has exited' },
      } satisfies SqliteDbReply);
    }
    const signal = caller.detached;
    ensureHost();
    ensureSqliteEngineFromProvider();

    if (req.op === 'open') {
      const { path, readOnly, enableForeignKeyConstraints } = req;
      if (
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        path.includes('\0') ||
        normalizePath(path) !== path
      ) {
        return encodeSqliteDbFrame({
          ok: false,
          error: {
            name: 'TypeError',
            message: 'Invalid SQLite path',
            code: 'ERR_INVALID_ARG_TYPE',
          },
        } satisfies SqliteDbReply);
      }
      table.openedPaths.add(path);
      return runGuarded(path, !readOnly, signal, () =>
        runWithContext(signal, () => {
          const db = new DatabaseSync(path, {
            open: true,
            timeout: 0,
            readOnly,
            enableForeignKeyConstraints,
          });
          const id = ++nextDbId;
          const entry: OwnerDbEntry = {
            db,
            path,
            readOnly,
            signal,
            stmts: new Map(),
            iters: new Map(),
            cleanup: () => {
              dbs.delete(id);
              entry.iters.clear();
              entry.stmts.clear();
              try {
                entry.db.close();
              } catch {
                // ignore
              }
            },
          };
          dbs.set(id, entry);
          signal.addEventListener('abort', entry.cleanup, { once: true });
          return id;
        }),
      );
    }

    const entry = dbs.get(req.dbId);
    if (!entry || entry.signal !== signal) {
      return encodeSqliteDbFrame({
        ok: false,
        error: { name: 'Error', message: 'database is not open', code: 'ERR_INVALID_STATE' },
      } satisfies SqliteDbReply);
    }

    switch (req.op) {
      case 'close':
        return runGuarded(entry.path, !entry.readOnly, signal, () => {
          entry.signal.removeEventListener('abort', entry.cleanup);
          dbs.delete(req.dbId);
          entry.iters.clear();
          entry.stmts.clear();
          return runWithContext(signal, () => {
            entry.db.close();
            return 0;
          });
        });

      case 'exec': {
        let updatedTimeout: number | undefined;
        BUSY_TIMEOUT_ANY_RE.lastIndex = 0;
        for (;;) {
          const match = BUSY_TIMEOUT_ANY_RE.exec(req.sql);
          if (match === null) break;
          updatedTimeout = Math.max(0, Number(match[1]));
        }
        const mightMutate = !entry.readOnly && !READ_ONLY_EXEC_RE.test(req.sql);
        return runGuarded(
          entry.path,
          !entry.readOnly,
          signal,
          () =>
            runWithContext(signal, () => {
              entry.db.exec(req.sql);
              if (updatedTimeout !== undefined) {
                entry.db.exec('PRAGMA busy_timeout = 0');
              }
              if (mightMutate) {
                snapshotCache.clear();
                table.bumpEpoch();
              }
              return 0;
            }),
          () => (updatedTimeout !== undefined ? { busyTimeout: updatedTimeout } : undefined),
        );
      }

      case 'prepare':
        return finishReply(
          runWithContext(signal, () => {
            const stmt = entry.db.prepare(req.sql);
            const stmtId = ++nextStmtId;
            entry.stmts.set(stmtId, { stmt, kv: parseSimpleKvSelect(req.sql) });
            return stmtId;
          }),
        );

      case 'get': {
        const prepared = entry.stmts.get(req.stmtId);
        if (!prepared) {
          return encodeSqliteDbFrame({
            ok: false,
            error: { name: 'Error', message: 'Unknown SQLite statement' },
          } satisfies SqliteDbReply);
        }
        const epochBefore = table.currentEpoch();
        let snapshot: SqliteKvSnapshot | undefined;
        const res = runWithContext(signal, () => {
          prepared.stmt.setReturnArrays(req.returnArrays);
          prepared.stmt.setAllowBareNamedParameters(req.allowBareNamed);
          const value = prepared.stmt.get(...(req.params as Parameters<StatementSync['get']>));
          if (req.wantSnapshot && prepared.kv !== null && table.currentEpoch() === epochBefore) {
            try {
              snapshot = getOrBuildSnapshot(entry, prepared.kv, req.returnArrays, epochBefore);
            } catch {
              snapshot = undefined;
            }
          }
          return value;
        });
        const epochAfter = table.currentEpoch();
        return finishReply(res, {
          epoch: epochAfter === epochBefore ? epochBefore : undefined,
          snapshot: epochAfter === epochBefore ? snapshot : undefined,
        });
      }

      case 'all': {
        const prepared = entry.stmts.get(req.stmtId);
        if (!prepared) {
          return encodeSqliteDbFrame({
            ok: false,
            error: { name: 'Error', message: 'Unknown SQLite statement' },
          } satisfies SqliteDbReply);
        }
        const epochBefore = table.currentEpoch();
        const res = runWithContext(signal, () => {
          prepared.stmt.setReturnArrays(req.returnArrays);
          prepared.stmt.setAllowBareNamedParameters(req.allowBareNamed);
          return prepared.stmt.all(...(req.params as Parameters<StatementSync['all']>));
        });
        const epochAfter = table.currentEpoch();
        return finishReply(res, {
          epoch: epochAfter === epochBefore ? epochBefore : undefined,
        });
      }

      case 'run': {
        const prepared = entry.stmts.get(req.stmtId);
        if (!prepared) {
          return encodeSqliteDbFrame({
            ok: false,
            error: { name: 'Error', message: 'Unknown SQLite statement' },
          } satisfies SqliteDbReply);
        }
        return runGuarded(entry.path, !entry.readOnly, signal, () =>
          runWithContext(signal, () => {
            prepared.stmt.setAllowBareNamedParameters(req.allowBareNamed);
            const result = prepared.stmt.run(...(req.params as Parameters<StatementSync['run']>));
            snapshotCache.clear();
            table.bumpEpoch();
            return result;
          }),
        );
      }

      case 'iterOpen': {
        const prepared = entry.stmts.get(req.stmtId);
        if (!prepared) {
          return encodeSqliteDbFrame({
            ok: false,
            error: { name: 'Error', message: 'Unknown SQLite statement' },
          } satisfies SqliteDbReply);
        }
        return finishReply(
          runWithContext(signal, () => {
            prepared.stmt.setReturnArrays(req.returnArrays);
            prepared.stmt.setAllowBareNamedParameters(req.allowBareNamed);
            const iter = prepared.stmt.iterate(
              ...(req.params as Parameters<StatementSync['iterate']>),
            );
            const iterId = ++nextIterId;
            entry.iters.set(iterId, iter);
            return iterId;
          }),
        );
      }

      case 'iterNext': {
        const iter = entry.iters.get(req.iterId);
        if (!iter) {
          return encodeSqliteDbFrame({ ok: true, value: { done: true } } satisfies SqliteDbReply);
        }
        return finishReply(
          runWithContext(signal, () => {
            const step = iter.next();
            if (step.done) {
              entry.iters.delete(req.iterId);
              return { done: true };
            }
            return { done: false, value: step.value };
          }),
        );
      }

      case 'iterClose': {
        const iter = entry.iters.get(req.iterId);
        if (iter) {
          entry.iters.delete(req.iterId);
          return finishReply(
            runWithContext(signal, () => {
              iter.return?.();
              return 0;
            }),
          );
        }
        return encodeSqliteDbFrame({ ok: true, value: 0 } satisfies SqliteDbReply);
      }

      default:
        return encodeSqliteDbFrame({
          ok: false,
          error: { name: 'Error', message: 'Invalid SQLite operation' },
        } satisfies SqliteDbReply);
    }
  };

  dispatcher.register(SQLITE_DB_METHOD, handler, {
    decodeBinaryRequest: (bytes) => decodeSqliteDbFrame(bytes),
  });
}
