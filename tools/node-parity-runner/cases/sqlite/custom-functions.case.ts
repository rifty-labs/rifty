import type { ParityCase } from '../../src/types.ts';

// `function` and `aggregate`: values both ways, options, refusals, and a guest's own exception.
const c: ParityCase = {
  kind: 'sqlite',
  code: `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
const show = (value) => typeof value === 'bigint' ? value + 'n' : value instanceof Uint8Array ? 'u8:' + [...value] : JSON.stringify(value);
const attempt = (label, run) => {
  try { console.log(label, show(run())); }
  catch (e) { console.log(label, 'threw', e.name, e.message); }
};
const value = (sql) => Object.values(db.prepare('SELECT ' + sql).get())[0];

console.log(show(db.function('plus', (a, b) => a + b)), value('plus(2, 3)'), value('typeof(plus(2, 3))'));
db.function('kinds', { varargs: true }, (...args) => args.map((v) => (v === null ? 'null' : typeof v) + ':' + show(v)).join(' '));
console.log(value("kinds(1, 1.5, 'te\\u0444t', NULL, x'0102', x'', '', 9007199254740991)"), '|', value('kinds()'));
db.function('big', { useBigIntArguments: true }, (v) => typeof v + (v * 2n));
console.log(value('big(4611686018427387904)'), value('big(-9223372036854775808)'));
attempt('unsafe integer', () => value('plus(9007199254740993, 1)'));
db.function('back', (which) => [null, undefined, 1.5, 'z\\u0444', new Uint8Array([1, 2]), 7n, 2n ** 63n, Promise.resolve(1), {}, true, Buffer.from('b'), NaN][which]);
for (let i = 0; i < 12; i++) attempt('back ' + i, () => value('typeof(back(' + i + '))') + ' ' + show(value('back(' + i + ')')));
let receiver; db.function('self', function () { receiver = this; return arguments.length; }); value('self()'); console.log(receiver === undefined || receiver === globalThis);
db.function('boom', () => { throw new RangeError('from guest'); });
attempt('guest exception', () => value('boom()'));
attempt('exec exception', () => db.exec('SELECT boom()'));
attempt('next statement', () => value('plus(1, 1)'));
attempt('wrong count', () => value('plus(1)')); attempt('unknown', () => value('nothing()'));
db.function('plus', () => 'replaced'); attempt('other arity stays', () => value('plus(1, 1)') + value('plus()'));
db.function('plus', (a, b) => a * b); attempt('same arity replaced', () => value('plus(4, 5)'));
db.function('direct', { directOnly: true }, () => 1); db.exec('CREATE VIEW v AS SELECT direct() AS d');
attempt('direct', () => value('direct()')); attempt('direct in a view', () => db.prepare('SELECT * FROM v').all());
db.function('det', { deterministic: true }, (x) => x); db.exec('CREATE TABLE t (a INTEGER, b TEXT)');
attempt('index on deterministic', () => db.exec('CREATE INDEX i ON t (det(a))'));
db.function('nondet', (x) => x); attempt('index on other', () => db.exec('CREATE INDEX j ON t (nondet(a))'));
db.function('nested', () => db.prepare('SELECT count(*) AS n FROM t').get().n); db.exec("INSERT INTO t VALUES (1, 'x'), (2, 'y'), (3, 'x')");
console.log(value('nested()'), show(db.prepare('SELECT a FROM t WHERE nondet(a) > 1 ORDER BY a').all()));

for (const args of [[], [1, () => 1], ['x'], ['x', 1], ['x', {}], ['x', 1, () => 1], ['x', null, () => 1], ['x', { varargs: 1 }, () => 1], ['x', { deterministic: 1 }, () => 1],
  ['x', { directOnly: 1 }, () => 1], ['x', { useBigIntArguments: null }, () => 1], ['x', {}, 1]]) attempt('function ' + args.length, () => db.function(...args));
attempt('undefined options', () => db.function('undef', undefined, () => 1));

db.aggregate('total2', { start: 0, step: (sum, x) => sum + x });
db.aggregate('joined', { start: () => [], step: (list, x, y) => { list.push(x + '-' + y); return list; }, result: (list) => list.join() });
console.log(value('total2(a) FROM t'), value('joined(a, b) FROM t'), show(db.prepare('SELECT b, total2(a) AS s FROM t GROUP BY b ORDER BY b').all()));
console.log(value('total2(a) FROM t WHERE a > 9'), show(value('joined(a, b) FROM t WHERE a > 9')), value('total2(a) + total2(a * 10) FROM t'));
db.aggregate('count2', { start: 0, varargs: true, step: (n, ...rest) => n + rest.length }); console.log(value('count2(a, b, 1) FROM t'));
db.aggregate('bigs', { start: 0n, useBigIntArguments: true, step: (n, x) => n + x }); console.log(value('bigs(a) FROM t'), value('typeof(bigs(a)) FROM t'));
const step = (n, x) => { if (x === 2) throw new Error('at two'); return n; };
db.aggregate('failing', { start: 0, step }); attempt('step exception', () => value('failing(a) FROM t')); attempt('step exception, all', () => db.prepare('SELECT failing(a) FROM t').all());
db.aggregate('failing2', { start: 0, step, result: () => { throw new Error('in result'); } }); attempt('both throw', () => value('failing2(a) FROM t'));
db.aggregate('badstart', { start: () => { throw new Error('no start'); }, step: (n) => n }); attempt('start exception', () => value('badstart() FROM t'));
db.aggregate('badresult', { start: 0, step: (n) => n, result: () => { throw new Error('no result'); } }); attempt('result exception', () => value('badresult() FROM t'));
attempt('no inverse, window', () => db.prepare('SELECT total2(a) OVER (ORDER BY a) FROM t').all());
for (const options of [{}, { start: 0 }, { start: 0, step: 1 }, { start: 0, step() {}, varargs: 1 }, { start: 0, step() {}, inverse: 1 }, { start: null, step: (a) => a }]) attempt('aggregate', () => db.aggregate('y', options));

const closed = new DatabaseSync(':memory:'); closed.function('gone', () => 1); closed.close();
attempt('closed function', () => closed.function('x', () => 1)); attempt('closed aggregate', () => closed.aggregate('x', {}));
closed.open(); attempt('reopened', () => closed.prepare('SELECT gone()').get());
`,
};

export default c;
