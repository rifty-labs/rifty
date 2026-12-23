import type { ParityCase } from '../../src/types.ts';

// What a driver reads to pick its dialect, a row's own shape, and the column names it lists.
const c: ParityCase = {
  kind: 'sqlite',
  code: `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO t VALUES (1, 'a')");
const rows = db.prepare('SELECT *, id + 1 FROM t');
for (const of of [db, rows]) console.log(Object.getOwnPropertyNames(Object.getPrototypeOf(of)).sort().join());
console.log(JSON.stringify([rows.get(), rows.all()]), Object.getPrototypeOf(rows.get()), rows.columns().map((c) => c.name + Object.keys(c)).join(), Object.getPrototypeOf(rows.columns()[0]));
console.log(db.prepare("INSERT INTO t VALUES (2, 'b')").columns(), JSON.stringify(db.prepare('SELECT 1 a, 2 a').get()));
console.log(db.location(), db.location('main'), db.location('temp'));
for (const run of [() => db.location(5), () => { db.close(); db.location(); }])
  try { run(); } catch (e) { console.log(e.name, e.code, e.message); }
`,
};

export default c;
