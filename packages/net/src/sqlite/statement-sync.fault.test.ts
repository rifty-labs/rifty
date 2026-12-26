import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { DatabaseSync } from './database-sync.ts';
import { initSqliteEngine } from './engine.ts';

let db: DatabaseSync;
beforeAll(async () => {
  await initSqliteEngine();
});
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t(a); INSERT INTO t VALUES(1), (2)');
});
afterEach(() => db.close());

// Node invalidates suspended iterators (net/sqlite-iterator-invalidation).
// If rifty resumes one, its rows must still use the current schema.
function checkNestedRead(read: () => unknown, expected: unknown): void {
  let result: unknown;
  try {
    result = read();
  } catch (error) {
    expect(error).toMatchObject({ code: 'ERR_INVALID_STATE' });
    return;
  }
  expect(result).toEqual(expected);
}

it('poisoned-cache: a suspended iterator cannot label a new execution with old names', () => {
  const stmt = db.prepare('SELECT * FROM t ORDER BY rowid');
  const outer = stmt.iterate();
  expect(outer.next().value).toEqual({ a: 1 });
  stmt.get();
  db.exec('ALTER TABLE t RENAME COLUMN a TO b');

  checkNestedRead(() => outer.next().value, { b: 1 });
  outer.return?.();
  expect(stmt.all()).toEqual([{ b: 1 }, { b: 2 }]);
});

it('checks even overwritten duplicate values and resets after a later row overflows', () => {
  const stmt = db.prepare(
    'SELECT CASE WHEN a = ? THEN 9007199254740992 ELSE a END AS x, a AS x FROM t ORDER BY rowid',
  );
  expect(() => stmt.all(2)).toThrowError(expect.objectContaining({ code: 'ERR_OUT_OF_RANGE' }));
  expect(stmt.all(0)).toEqual([{ x: 1 }, { x: 2 }]);
});

it('poisoned-cache: binding resets a cursor opened by a parameter getter', () => {
  const stmt = db.prepare('SELECT * FROM t WHERE rowid >= :p OR :p IS NULL ORDER BY rowid');
  const nested = stmt.iterate();
  checkNestedRead(
    () =>
      stmt.all({
        get p() {
          expect(nested.next().value).toEqual({ a: 1 });
          db.exec('ALTER TABLE t RENAME COLUMN a TO b');
          return 1;
        },
      }),
    [{ b: 1 }, { b: 2 }],
  );
  nested.return?.();
});
