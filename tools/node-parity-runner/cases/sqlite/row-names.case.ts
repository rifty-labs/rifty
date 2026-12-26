import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'sqlite',
  code: `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t(a); INSERT INTO t VALUES(1), (2), (3), (4)');
    const stmt = db.prepare('SELECT *, rowid AS dup, rowid+10 AS dup, rowid AS __proto__ FROM t ORDER BY rowid');
    for (const row of stmt.iterate()) {
      console.log(JSON.stringify([Object.getPrototypeOf(row) === null, row]));
      if (Array.isArray(row)) stmt.setReturnArrays(false);
      else if (row.a === 1) stmt.setReturnArrays(true);
      else break;
    }

    db.exec('ALTER TABLE t RENAME COLUMN a TO b');
    console.log(JSON.stringify(stmt.all()));
    db.close();
  `,
};

export default c;
