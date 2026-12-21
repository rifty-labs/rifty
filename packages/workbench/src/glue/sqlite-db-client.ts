import { type KernelSyncApi, type SyncRpcDispatcher, getKernelDispatcher } from '@riftydev/kernel';
import {
  type SqliteRemoteDatabase,
  type SqliteRemoteRow,
  type SqliteRemoteRunResult,
  type SqliteRemoteStatement,
  setSqliteRemoteDatabaseHost,
} from '@riftydev/net/sqlite/engine';
import { FS_METHODS } from '@riftydev/runtime-js/internal';
import { linkView, normalizePath, syncMirror } from '@riftydev/vfs/internal';
import { type GuestLayout, createGuestLayout, resolveGuestPath } from '../workers/guest-layout.ts';
import { decodeSqliteDbFrame, encodeSqliteDbFrame } from './sqlite-db-codec.ts';
import {
  SQLITE_DB_METHOD,
  type SqliteDbReply,
  type SqliteDbRequest,
  isCacheableSelectSql,
  parseSimpleKvSelect,
  restoreSqliteError,
} from './sqlite-db-protocol.ts';

const BUSY_DELAYS_MS = [1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100] as const;
const BUSY_TIMEOUT_ONLY_RE = /^\s*PRAGMA\s+busy_timeout\s*=\s*(-?\d+)\s*;?\s*$/i;
const BUSY_TIMEOUT_READ_RE = /^\s*PRAGMA\s+busy_timeout\s*;?\s*$/i;
const TX_START_RE = /\b(BEGIN|SAVEPOINT)\b/i;
const TX_END_ONLY_RE = /^\s*(COMMIT|END|ROLLBACK)(\s+TRANSACTION)?\s*;?\s*$/i;
const RELAYS = new Set<string>(['sqlite.file', SQLITE_DB_METHOD, ...Object.values(FS_METHODS)]);
const MAX_LOCAL_MEMO_ENTRIES = 256;

function cloneValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return copy as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = cloneValue(value[i]);
    return out as unknown as T;
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj)) {
    out[k] = cloneValue(obj[k]);
  }
  return out as unknown as T;
}

function encodeParamsKey(params: readonly unknown[]): string | null {
  if (params.length === 0) return '';
  let out = '';
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (typeof p === 'string') out += `s:${p.length}:${p}|`;
    else if (typeof p === 'number') out += `n:${p}|`;
    else if (p === null) out += 'null|';
    else if (typeof p === 'boolean') out += p ? 't|' : 'f|';
    else return null;
  }
  return out;
}

function parseRemoteTarget(
  filename: string,
  readOnly: boolean,
  layout: GuestLayout | undefined,
  canonical: (path: string) => string,
): { ownerPath: string; readOnly: boolean } | null {
  if (filename === '' || filename === ':memory:') return null;
  let pathPart = filename;
  let effectiveReadOnly = readOnly;
  if (filename.startsWith('file:')) {
    try {
      const url = new URL(filename);
      const mode = url.searchParams.get('mode');
      if (mode === 'memory') return null;
      if (mode === 'ro') effectiveReadOnly = true;
      pathPart = decodeURIComponent(url.pathname);
    } catch {
      const qIdx = filename.indexOf('?');
      const rawPath = qIdx === -1 ? filename.slice(5) : filename.slice(5, qIdx);
      const query = qIdx === -1 ? '' : filename.slice(qIdx + 1);
      const params = new URLSearchParams(query);
      if (params.get('mode') === 'memory') return null;
      if (params.get('mode') === 'ro') effectiveReadOnly = true;
      pathPart = decodeURIComponent(rawPath);
    }
    if (pathPart === '' || pathPart === ':memory:') return null;
  }
  const abs = pathPart.startsWith('/') ? pathPart : `${globalThis.process.cwd()}/${pathPart}`;
  let resolvedGuest: string;
  try {
    resolvedGuest = canonical(abs);
  } catch {
    throw Object.assign(new Error('unable to open database file'), {
      code: 'ERR_SQLITE_ERROR',
      errcode: 14,
      errstr: 'unable to open database file',
    });
  }
  if (!layout) return { ownerPath: normalizePath(resolvedGuest), readOnly: effectiveReadOnly };
  const mapped = resolveGuestPath(layout, resolvedGuest);
  if (mapped.kind !== 'mount') return null;
  return { ownerPath: mapped.owner, readOnly: effectiveReadOnly };
}

interface LocalKvCache {
  epoch: number;
  returnArrays: boolean;
  map: Map<string, unknown>;
}

/**
 * Child-side installer: routes file-backed `DatabaseSync` calls over `sqlite.db`
 * directly to the owner's single SQLite engine with deadlock-free client-side busy retry
 * and zero-round-trip epoch-validated read caching when `epochSab` is provided.
 */
export function installRemoteSqliteDatabaseHost(
  api: KernelSyncApi,
  remoteFsRoot?: string,
  publicRoot?: string,
  originalNpm = false,
  epochSab?: SharedArrayBuffer | null,
): void {
  if (!globalThis.crossOriginIsolated) return;
  const layout =
    remoteFsRoot && publicRoot
      ? createGuestLayout(publicRoot, remoteFsRoot, originalNpm)
      : undefined;
  const fs = syncMirror();
  const links = linkView(fs);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const epochView = epochSab ? new Int32Array(epochSab) : null;
  const dispatcher = getKernelDispatcher();

  const currentEpoch = (): number => (epochView ? Atomics.load(epochView, 0) : 0);

  const sleepMs = (ms: number): void => {
    const end = performance.now() + ms;
    while (dispatcher.getAttachmentCount() > 0) {
      dispatcher.pumpAttached(RELAYS, end);
      const left = end - performance.now();
      if (left <= 0) return;
      Atomics.wait(pause, 0, 0, Math.min(1, left));
    }
    Atomics.wait(pause, 0, 0, Math.max(0, end - performance.now()));
  };

  const rpc = (req: SqliteDbRequest): SqliteDbReply => {
    const raw = api.callBinary(SQLITE_DB_METHOD, encodeSqliteDbFrame(req));
    if (!(raw instanceof Uint8Array)) {
      throw new TypeError('sqlite.db: expected binary reply');
    }
    return decodeSqliteDbFrame(raw) as SqliteDbReply;
  };

  const callWithBusyRetry = (
    req: SqliteDbRequest,
    getTimeoutMs: () => number,
  ): Extract<SqliteDbReply, { readonly ok: true }> => {
    let elapsed = 0;
    let attempt = 0;
    for (;;) {
      const reply = rpc(req);
      if (reply.ok) return reply;
      if (!reply.busy) throw restoreSqliteError(reply.error);
      const timeoutMs = getTimeoutMs();
      if (timeoutMs <= 0 || elapsed >= timeoutMs) {
        throw restoreSqliteError(reply.error);
      }
      const delay = Math.min(
        BUSY_DELAYS_MS[Math.min(attempt, BUSY_DELAYS_MS.length - 1)]!,
        timeoutMs - elapsed,
      );
      sleepMs(delay);
      elapsed += delay;
      attempt++;
    }
  };

  setSqliteRemoteDatabaseHost({
    open(filename, options): SqliteRemoteDatabase | null {
      const target = parseRemoteTarget(filename, options.readOnly, layout, (p) =>
        links.canonical(p, true),
      );
      if (target === null) return null;

      let busyTimeoutMs = Math.max(0, options.timeout);
      let inTransaction = false;
      let savepointUsed = false;
      const openReply = callWithBusyRetry(
        {
          op: 'open',
          path: target.ownerPath,
          readOnly: target.readOnly,
          enableForeignKeyConstraints: options.enableForeignKeyConstraints,
        },
        () => busyTimeoutMs,
      );
      const dbId = openReply.value as number;

      return {
        exec(sql: string): void {
          const onlyMatch = BUSY_TIMEOUT_ONLY_RE.exec(sql);
          if (onlyMatch) {
            busyTimeoutMs = Math.max(0, Number(onlyMatch[1]));
            return;
          }
          if (TX_START_RE.test(sql)) {
            inTransaction = true;
            if (/\bSAVEPOINT\b/i.test(sql)) savepointUsed = true;
          }
          const reply = callWithBusyRetry({ op: 'exec', dbId, sql }, () => busyTimeoutMs);
          if (reply.busyTimeout !== undefined) {
            busyTimeoutMs = reply.busyTimeout;
          }
          if (!savepointUsed && TX_END_ONLY_RE.test(sql)) {
            inTransaction = false;
          }
        },
        prepare(sql: string): SqliteRemoteStatement {
          if (BUSY_TIMEOUT_READ_RE.test(sql)) {
            const row = (returnArrays: boolean): SqliteRemoteRow =>
              returnArrays ? [busyTimeoutMs] : { timeout: busyTimeoutMs };
            return {
              all: (_p, returnArrays) => [row(returnArrays)],
              get: (_p, returnArrays) => row(returnArrays),
              run: () => ({ lastInsertRowid: 0, changes: 0 }),
              *iterate(_p, returnArrays) {
                yield row(returnArrays);
              },
            };
          }
          const prepReply = callWithBusyRetry({ op: 'prepare', dbId, sql }, () => busyTimeoutMs);
          const stmtId = prepReply.value as number;
          const isKv = parseSimpleKvSelect(sql) !== null;
          const cacheableSelect = isCacheableSelectSql(sql);

          let kvCache: LocalKvCache | null = null;
          let memoEpoch = 0;
          const getMemo = new Map<string, SqliteRemoteRow | undefined>();
          const allMemo = new Map<string, SqliteRemoteRow[]>();

          const canUseReadCache = (): boolean => epochView !== null && !inTransaction;

          return {
            all(params, returnArrays, allowBareNamed): SqliteRemoteRow[] {
              if (cacheableSelect && canUseReadCache()) {
                const ep = currentEpoch();
                const pKey = encodeParamsKey(params);
                if (pKey !== null) {
                  const fullKey = `${returnArrays ? 1 : 0}:${allowBareNamed ? 1 : 0}:${pKey}`;
                  if (memoEpoch === ep && allMemo.has(fullKey)) {
                    return cloneValue(allMemo.get(fullKey)!);
                  }
                  const r = callWithBusyRetry(
                    { op: 'all', dbId, stmtId, params, returnArrays, allowBareNamed },
                    () => busyTimeoutMs,
                  );
                  const rows = r.value as SqliteRemoteRow[];
                  if (r.epoch !== undefined && r.epoch === currentEpoch()) {
                    if (memoEpoch !== r.epoch) {
                      memoEpoch = r.epoch;
                      getMemo.clear();
                      allMemo.clear();
                    }
                    if (allMemo.size < MAX_LOCAL_MEMO_ENTRIES) {
                      allMemo.set(fullKey, cloneValue(rows));
                    }
                  }
                  return rows;
                }
              }
              const r = callWithBusyRetry(
                { op: 'all', dbId, stmtId, params, returnArrays, allowBareNamed },
                () => busyTimeoutMs,
              );
              return r.value as SqliteRemoteRow[];
            },
            get(params, returnArrays, allowBareNamed): SqliteRemoteRow | undefined {
              if (
                isKv &&
                canUseReadCache() &&
                params.length === 1 &&
                typeof params[0] === 'string'
              ) {
                const ep = currentEpoch();
                const key = params[0];
                if (kvCache && kvCache.epoch === ep && kvCache.returnArrays === returnArrays) {
                  const hit = kvCache.map.get(key);
                  return hit === undefined ? undefined : cloneValue(hit as SqliteRemoteRow);
                }
                const r = callWithBusyRetry(
                  {
                    op: 'get',
                    dbId,
                    stmtId,
                    params,
                    returnArrays,
                    allowBareNamed,
                    wantSnapshot: true,
                  },
                  () => busyTimeoutMs,
                );
                if (r.snapshot && r.snapshot.epoch === currentEpoch()) {
                  const map = new Map<string, unknown>();
                  for (let i = 0; i < r.snapshot.entries.length; i++) {
                    const entry = r.snapshot.entries[i]!;
                    map.set(entry[0], entry[1]);
                  }
                  kvCache = { epoch: r.snapshot.epoch, returnArrays, map };
                }
                return r.value as SqliteRemoteRow | undefined;
              }
              if (cacheableSelect && canUseReadCache()) {
                const ep = currentEpoch();
                const pKey = encodeParamsKey(params);
                if (pKey !== null) {
                  const fullKey = `${returnArrays ? 1 : 0}:${allowBareNamed ? 1 : 0}:${pKey}`;
                  if (memoEpoch === ep && getMemo.has(fullKey)) {
                    return cloneValue(getMemo.get(fullKey));
                  }
                  const r = callWithBusyRetry(
                    { op: 'get', dbId, stmtId, params, returnArrays, allowBareNamed },
                    () => busyTimeoutMs,
                  );
                  const row = r.value as SqliteRemoteRow | undefined;
                  if (r.epoch !== undefined && r.epoch === currentEpoch()) {
                    if (memoEpoch !== r.epoch) {
                      memoEpoch = r.epoch;
                      getMemo.clear();
                      allMemo.clear();
                    }
                    if (getMemo.size < MAX_LOCAL_MEMO_ENTRIES) {
                      getMemo.set(fullKey, cloneValue(row));
                    }
                  }
                  return row;
                }
              }
              const r = callWithBusyRetry(
                { op: 'get', dbId, stmtId, params, returnArrays, allowBareNamed },
                () => busyTimeoutMs,
              );
              return r.value as SqliteRemoteRow | undefined;
            },
            run(params, allowBareNamed): SqliteRemoteRunResult {
              kvCache = null;
              getMemo.clear();
              allMemo.clear();
              const r = callWithBusyRetry(
                { op: 'run', dbId, stmtId, params, allowBareNamed },
                () => busyTimeoutMs,
              );
              return r.value as SqliteRemoteRunResult;
            },
            *iterate(params, returnArrays, allowBareNamed): IterableIterator<SqliteRemoteRow> {
              const openIter = callWithBusyRetry(
                { op: 'iterOpen', dbId, stmtId, params, returnArrays, allowBareNamed },
                () => busyTimeoutMs,
              );
              const iterId = openIter.value as number;
              let closed = false;
              try {
                for (;;) {
                  const step = callWithBusyRetry(
                    { op: 'iterNext', dbId, iterId },
                    () => busyTimeoutMs,
                  ).value as { done: boolean; value?: SqliteRemoteRow };
                  if (step.done) {
                    closed = true;
                    return;
                  }
                  yield step.value as SqliteRemoteRow;
                }
              } finally {
                if (!closed) {
                  try {
                    rpc({ op: 'iterClose', dbId, iterId });
                  } catch {
                    // ignore on teardown
                  }
                }
              }
            },
          };
        },
        close(): void {
          callWithBusyRetry({ op: 'close', dbId }, () => busyTimeoutMs);
        },
      };
    },
  });
}

/** Relay `sqlite.db` binary frames transparently for any nested worker that isn't 1-hop direct. */
export function installSqliteDbRelay(dispatcher: SyncRpcDispatcher, api: KernelSyncApi): void {
  dispatcher.register(
    SQLITE_DB_METHOD,
    (bytes) => api.callBinary(SQLITE_DB_METHOD, bytes as Uint8Array),
    { decodeBinaryRequest: (bytes) => bytes },
  );
}
