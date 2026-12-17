import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync as Native } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { SyncRpcDispatcher, createSabRing } from '@riftydev/kernel';
import { DatabaseSync } from '@riftydev/net/sqlite/database-sync';
import { initSqliteEngineSync } from '@riftydev/net/sqlite/engine';
import { MemoryFsSync, setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { installSqliteFiles } from './sqlite-files.ts';
import { installSqliteOwner, sqliteCall } from './sqlite-owner.ts';

const root = mkdtempSync(join(tmpdir(), 'sqlite-open-'));
const store = new MemoryFsSync();
const owner = new SyncRpcDispatcher();
const saved = syncStore();
beforeAll(() => {
  store.mkdirSync(root, { recursive: true });
  setSyncMirror(store);
  installSqliteOwner(owner, store);
  const caller = owner.attach(createSabRing().ring);
  vi.stubGlobal('crossOriginIsolated', true);
  installSqliteFiles(
    sqliteCall({
      call: (method, payload) => owner.dispatch({ method, payload }, caller),
      callBinary: (method, payload) => owner.dispatch({ binary: true, method, payload }, caller),
    }),
  );
  initSqliteEngineSync(
    readFileSync(createRequire(import.meta.url).resolve('@riftydev/net/sql.wasm')),
  );
});
afterAll(() => {
  owner.detachAll();
  setSyncMirror(saved);
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function errorOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    const { message, code, errcode, errstr } = error as Error & {
      code: string;
      errcode: number;
      errstr: string;
    };
    return { message, code, errcode, errstr };
  }
  throw Error('unexpected SQLite success');
}

for (const kind of ['readonly', 'buffer', 'url', 'uri', 'url-query', 'memory-uri'] as const) {
  it(`opens ${kind} like live Node`, () => {
    const path = join(root, `${kind} ü#.db`);
    const url = pathToFileURL(path);
    const uri = `${url.href}?mode=ro`;
    function check(DB: typeof Native | typeof DatabaseSync, exists: (p: string) => boolean) {
      if (kind === 'memory-uri') {
        const db = new DB('file::memory:');
        try {
          return db.prepare('PRAGMA database_list').get();
        } finally {
          db.close();
        }
      }
      const writer = new DB(path);
      writer.exec('CREATE TABLE t(x);INSERT INTO t VALUES(7)');
      const filename =
        kind === 'buffer'
          ? Buffer.from(path)
          : kind === 'url'
            ? url
            : kind === 'uri'
              ? uri
              : kind === 'url-query'
                ? new URL(uri)
                : path;
      const reader = new DB(filename, { readOnly: kind === 'readonly' });
      try {
        reader.exec('BEGIN');
        const row = reader.prepare('SELECT x FROM t').get();
        const busy = errorOf(() => writer.exec('BEGIN EXCLUSIVE'));
        reader.exec('ROLLBACK');
        writer.exec('BEGIN EXCLUSIVE;ROLLBACK');
        if (kind === 'buffer' || kind === 'url') {
          reader.exec('INSERT INTO t VALUES(8)');
          return { row, busy, rows: writer.prepare('SELECT x FROM t ORDER BY x').all() };
        }
        const denied = errorOf(() => reader.exec('INSERT INTO t VALUES(8)'));
        const absent = `${path}.missing`;
        const missing = errorOf(() => new DB(absent, { readOnly: true }));
        return {
          row,
          busy,
          denied,
          missing,
          created: exists(absent),
          rows: writer.prepare('SELECT x FROM t').all(),
        };
      } finally {
        reader.close();
        writer.close();
      }
    }
    const expected = check(Native, existsSync);
    expect(check(DatabaseSync, (p) => store.existsSync(p))).toEqual(expected);
  });
}

it('refuses SQLite URI overrides that would split a guest path onto a private wasm filesystem', () => {
  for (const key of ['vfs', '%76fs']) {
    expect(() => new DatabaseSync(`file:split.db?${key}=unix`)).toThrow(/VFS/);
  }
});

it.each(['read', 'write', 'journal'])(
  'refuses stale %s after replacement under an existing exclusive lock',
  (kind) => {
    const path = join(root, `stale-${kind}.db`);
    const db = new DatabaseSync(path);
    const target = kind === 'journal' ? `${path}-journal` : path;
    db.exec(
      'PRAGMA cache_size=1; CREATE TABLE t(v); INSERT INTO t VALUES(zeroblob(65536)); BEGIN EXCLUSIVE',
    );
    if (kind !== 'read') db.exec('UPDATE t SET v=1');
    store.renameSync(target, `${target}.old`);
    const replacement = new Uint8Array(70000).fill(42);
    store.writeFileSync(target, replacement);
    try {
      const result = errorOf(() =>
        db.exec(kind === 'read' ? 'SELECT sum(length(hex(v))) FROM t' : 'COMMIT'),
      );
      expect(result.errcode).toBe(10);
    } finally {
      db.close();
      expect(store.existsSync(target)).toBe(true);
      expect(Buffer.from(store.readFileBytesSync(target)).equals(replacement)).toBe(true);
    }
  },
);
