import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  installSqliteOwner(owner, () => store);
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

// Whatever the spelling, SQL that succeeds leaves its rows where the guest's fs sees them.
const spellings: Record<string, (path: string) => string> = {
  plain: (p) => p,
  'vfs=unix': (p) => `${pathToFileURL(p).href}?vfs=unix`,
  'escaped vfs': (p) => `${pathToFileURL(p).href}?%76fs=unix`,
  'vfs cut by NUL': (p) => `${pathToFileURL(p).href}?vfs%00x=unix`,
  'unknown vfs': (p) => `${pathToFileURL(p).href}?vfs=nope`,
  'mode=rwc': (p) => `${pathToFileURL(p).href}?mode=rwc&cache=private`,
  'mode=rw on a missing file': (p) => `${pathToFileURL(p).href}?mode=rw`,
  'mode=memory': (p) => `${pathToFileURL(p).href}?mode=memory`,
  'mode=bogus': (p) => `${pathToFileURL(p).href}?mode=bogus`,
  authority: (p) => `file://example.com${p}`,
  temporary: () => '',
  memory: () => ':memory:',
};
for (const how of ['open', 'attach to memory', 'attach to a file'] as const) {
  it.each(Object.keys(spellings))(`${how}: %s like live Node`, (name) => {
    const path = join(root, `${how} ${name}`.replaceAll(/[^a-z]/g, '-'));
    const target = spellings[name]!(path);
    function check(DB: typeof Native | typeof DatabaseSync, exists: (p: string) => boolean) {
      let db: InstanceType<typeof DB> | undefined;
      let outcome: unknown;
      try {
        db = new DB(
          how === 'open' ? target : how === 'attach to memory' ? ':memory:' : `${path}.main`,
        );
        if (how !== 'open') db.exec(`ATTACH '${target}' AS o`);
        const schema = how === 'open' ? 'main' : 'o';
        db.exec(`CREATE TABLE ${schema}.t(x);INSERT INTO ${schema}.t VALUES(7)`);
        const list = db.prepare('PRAGMA database_list').all();
        outcome = { list, mode: db.prepare(`PRAGMA ${schema}.journal_mode`).get() };
      } catch (error) {
        outcome = errorOf(() => {
          throw error;
        });
      }
      db?.close();
      const left = exists(path);
      if (!left) return { outcome, left };
      const again = new DB(path);
      try {
        return { outcome, left, rows: again.prepare('SELECT x FROM t').all() };
      } finally {
        again.close();
      }
    }
    const expected = check(Native, existsSync);
    expect(check(DatabaseSync, (p) => store.existsSync(p))).toEqual(expected);
  });
}

it('refuses the lock variants of the unix VFS instead of opening a private file', () => {
  const uri = `${pathToFileURL(join(root, 'variant.db')).href}?vfs=unix-none`;
  expect(() => new DatabaseSync(uri)).toThrow('no such vfs: unix-none');
  const db = new DatabaseSync(':memory:');
  expect(() => db.exec(`ATTACH '${uri}' AS o`)).toThrow('no such vfs: unix-none');
  db.close();
});

it('commits across attached files and leaves no journal, like live Node', () => {
  const path = join(root, 'multi.db');
  const other = join(root, 'multi-other.db');
  function check(DB: typeof Native | typeof DatabaseSync, list: () => string[]) {
    const a = new DB(path);
    const b = new DB(path);
    try {
      a.exec(`CREATE TABLE t(x);ATTACH '${other}' AS o;CREATE TABLE o.t(x)`);
      a.exec('BEGIN;INSERT INTO t VALUES(1);INSERT INTO o.t VALUES(2);COMMIT');
      // An empty journal stays on disk while two connections close and probe.
      a.exec('PRAGMA journal_mode=TRUNCATE;INSERT INTO t VALUES(3)');
      b.exec('PRAGMA journal_mode=DELETE;BEGIN');
      const rows = b.prepare('SELECT x FROM t').all();
      a.close();
      b.exec('INSERT INTO t VALUES(4);COMMIT');
      return { rows, total: b.prepare('SELECT count(*) AS n FROM t').get(), left: list() };
    } finally {
      b.close();
    }
  }
  const names = (all: readonly string[]) => all.filter((n) => n.startsWith('multi')).sort();
  const expected = check(Native, () => names(readdirSync(root)));
  expect(check(DatabaseSync, () => names(store.readdirSync(root).map((e) => e.name)))).toEqual(
    expected,
  );
});

it('deletes a journal it closed before other databases were used, like live Node', () => {
  function check(DB: typeof Native | typeof DatabaseSync, list: () => string[]) {
    const path = join(root, 'paused.db');
    const a = new DB(path);
    try {
      a.exec('PRAGMA journal_mode=TRUNCATE;CREATE TABLE t(x);INSERT INTO t VALUES(1),(2)');
      a.exec(`ATTACH '${join(root, 'paused-other.db')}' AS o;CREATE TABLE o.u(x)`);
      const rows = a.prepare('SELECT x FROM t').iterate();
      rows.next();
      a.exec('INSERT INTO o.u VALUES(9)');
      const mode = a.prepare('PRAGMA main.journal_mode=DELETE').get();
      return { mode, left: list(), next: rows.next().value };
    } finally {
      a.close();
    }
  }
  const names = (all: readonly string[]) => all.filter((n) => n.startsWith('paused')).sort();
  const expected = check(Native, () => names(readdirSync(root)));
  expect(check(DatabaseSync, () => names(store.readdirSync(root).map((e) => e.name)))).toEqual(
    expected,
  );
});

it.each(['replaces', 'creates'])(
  'deletes the journal another process %s while this one reads, like live Node',
  (how) => {
    const path = join(root, `foreign-${how}.db`);
    const journal = `${path}-journal`;
    function check(
      DB: typeof Native | typeof DatabaseSync,
      fs: {
        write(p: string): void;
        rename(from: string, to: string): void;
        exists(p: string): boolean;
      },
    ) {
      const db = new DB(path);
      try {
        if (how === 'replaces') db.exec('PRAGMA journal_mode=TRUNCATE');
        db.exec('CREATE TABLE t(x);INSERT INTO t VALUES(1),(2);PRAGMA journal_mode=TRUNCATE');
        const rows = db.prepare('SELECT x FROM t').iterate();
        rows.next();
        const before = fs.exists(journal);
        fs.write(`${path}.new`);
        fs.rename(`${path}.new`, journal);
        const mode = db.prepare('PRAGMA journal_mode=DELETE').get();
        return { before, mode, left: fs.exists(journal) };
      } finally {
        db.close();
      }
    }
    const expected = check(Native, {
      write: (p) => writeFileSync(p, ''),
      rename: renameSync,
      exists: existsSync,
    });
    expect(expected).toMatchObject({ before: how === 'replaces', left: false });
    expect(
      check(DatabaseSync, {
        write: (p) => store.writeFileSync(p, new Uint8Array()),
        rename: (from, to) => store.renameSync(from, to),
        exists: (p) => store.existsSync(p),
      }),
    ).toEqual(expected);
  },
);

it('keeps a directory at the journal path, like live Node', () => {
  const path = join(root, 'directory.db');
  const journal = `${path}-journal`;
  function check(
    DB: typeof Native | typeof DatabaseSync,
    fs: Pick<typeof store, 'rmSync' | 'mkdirSync' | 'existsSync'>,
  ) {
    const db = new DB(path);
    try {
      db.exec('PRAGMA journal_mode=TRUNCATE;CREATE TABLE t(x);INSERT INTO t VALUES(1),(2)');
      const rows = db.prepare('SELECT x FROM t').iterate();
      rows.next();
      fs.rmSync(journal, { force: false });
      fs.mkdirSync(journal, {});
      const mode = db.prepare('PRAGMA journal_mode=DELETE').get();
      return { mode, kept: fs.existsSync(journal) };
    } finally {
      db.close();
    }
  }
  const expected = check(Native, { rmSync, mkdirSync, existsSync } as never);
  expect(expected.kept).toBe(true);
  expect(check(DatabaseSync, store)).toEqual(expected);
});

it.each(['', 'stale bytes'])('treats journal %j of an empty database like live Node', (content) => {
  const path = join(root, `empty-${content.length}.db`);
  for (const [file, data] of [
    [path, ''],
    [`${path}-journal`, content],
  ] as const) {
    writeFileSync(file, data);
    store.writeFileSync(file, Buffer.from(data));
  }
  function check(DB: typeof Native | typeof DatabaseSync, exists: (p: string) => boolean) {
    const db = new DB(path);
    const rows = db.prepare('SELECT * FROM sqlite_schema').all();
    db.close();
    return { rows, left: exists(`${path}-journal`) };
  }
  const expected = check(Native, existsSync);
  expect(expected.left).toBe(content === '');
  expect(check(DatabaseSync, (p) => store.existsSync(p))).toEqual(expected);
});

it.each(['mode=rw', 'mode=rwc'])('refuses %s of a read-only open like live Node', (query) => {
  const path = join(root, 'ro-uri.db');
  for (const DB of [Native, DatabaseSync]) new DB(path).close();
  const open = (DB: typeof Native | typeof DatabaseSync) =>
    errorOf(() => new DB(`${pathToFileURL(path).href}?${query}`, { readOnly: true }));
  expect(open(DatabaseSync)).toEqual(open(Native));
});

it('names the missing WAL support through ATTACH, and only for a SQLite header', () => {
  const wal = join(root, 'wal.db');
  const native = new Native(wal);
  native.exec('PRAGMA journal_mode=WAL;CREATE TABLE t(x)');
  native.close();
  store.writeFileSync(wal, readFileSync(wal));
  const db = new DatabaseSync(':memory:');
  expect(() => db.exec(`ATTACH '${wal}' AS w`)).toThrow(/WAL database/);
  expect(() => db.prepare('SELECT * FROM no_such_table')).toThrow(/no such table/);
  expect(() => db.exec(`ATTACH '${join(root, 'none', 'x.db')}' AS w`)).toThrow(
    /unable to open database/,
  );
  db.close();

  const junk = join(root, 'junk.db');
  const bytes = Buffer.alloc(100);
  bytes[18] = 2;
  writeFileSync(junk, bytes);
  store.writeFileSync(junk, bytes);
  const read = (DB: typeof Native | typeof DatabaseSync) => {
    return errorOf(() => new DB(junk).prepare('SELECT * FROM t'));
  };
  expect(read(DatabaseSync)).toEqual(read(Native));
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
