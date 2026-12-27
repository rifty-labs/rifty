import type { ParityCase } from '../../src/types.ts';

/** What an assertion says: Node's message, diff, code, flags, enumerable names, for each function. */
const program = `
const assert = require('node:assert');
const { AssertionError } = assert;
const strip = (text) => text.replace(/\\n\\s+at .*/g, '');
const show = (name, fn) => {
  try {
    const value = fn();
    console.log(name + ': passed', value);
  } catch (e) {
    console.log(name + ': ' + (e instanceof AssertionError) + ' ' + e.name + ' ' + e.code + ' ' + e.generatedMessage + ' ' + e.operator + ' ' + Object.keys(e));
    console.log(e.message);
  }
};
const long = (n, f = (i) => i) => Array.from({ length: n }, (_, i) => f(i));
class Point { constructor(x) { this.x = x; } }

show('ok', () => assert.ok(0));
show('call', () => assert(null));
show('ok expression', () => { const a = { b: [false] }; assert.ok(a.b[0] && true, undefined); });
show('ok two on a line', () => { assert(1); assert.equal(1, 1); assert(typeof 5 === 'string'); });
show('ok no argument', () => assert.ok());
show('ok message', () => assert.ok(false, 'given'));
show('ok error', () => assert.ok(false, new TypeError('mine')));
show('ok over lines', () => assert.ok(
  [1, 2].includes(3),
));
show('strict ok', () => assert.strict.ok(''));
show('equal', () => assert.equal(1, 2));
show('equal none', () => assert.equal(1));
show('equal NaN', () => assert.equal(NaN, NaN));
show('notEqual', () => assert.notEqual('a', 'a'));
show('strictEqual', () => assert.strictEqual(1, 2));
show('strictEqual text', () => assert.strictEqual('a\\nb\\nc', 'a\\nB\\nc'));
show('strictEqual long text', () => assert.strictEqual('x'.repeat(200), 'x'.repeat(201)));
show('strictEqual objects', () => assert.strictEqual({ a: 1 }, { a: 1 }));
show('strictEqual types', () => assert.strictEqual([1, 2], '1,2'));
show('strictEqual message', () => assert.strictEqual(1, 2, 'why %s'));
show('notStrictEqual', () => assert.notStrictEqual(5, 5));
show('notStrictEqual object', () => { const a = { a: 1, b: { c: 2 } }; assert.notStrictEqual(a, a); });
show('deepEqual', () => assert.deepEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }));
show('deepEqual none', () => assert.deepEqual(1));
show('deepStrictEqual', () => assert.deepStrictEqual({ a: 1, b: { c: [1, 2, 3] } }, { a: 1, b: { c: [1, 2, 4] } }));
show('deepStrictEqual class', () => assert.deepStrictEqual(new Point(1), { x: 1 }));
show('deepStrictEqual map', () => assert.deepStrictEqual(new Map([[1, new Set([2])]]), new Map([[1, new Set([3])]])));
show('deepStrictEqual long', () => assert.deepStrictEqual(long(60), long(60, (i) => (i === 30 ? -1 : i))));
show('deepStrictEqual longer', () => assert.deepStrictEqual(long(400), long(400, (i) => i + 1)));
show('deepStrictEqual date', () => assert.deepStrictEqual(new Date(0), new Date(1)));
show('deepStrictEqual -0', () => assert.deepStrictEqual([-0], [0]));
show('deepStrictEqual bytes', () => assert.deepStrictEqual(Buffer.from('ab'), Buffer.from('ac')));
show('deepStrictEqual huge', () => assert.equal(new Uint8Array(1 << 20), 1));
show('notDeepStrictEqual', () => assert.notDeepStrictEqual({ a: 1 }, { a: 1 }));
show('notDeepEqual', () => assert.notDeepEqual([1], ['1']));
show('partialDeepStrictEqual', () => assert.partialDeepStrictEqual({ a: 1, b: 2 }, { a: 2 }));
show('fail', () => assert.fail());
show('fail message', () => assert.fail('reason'));
show('ifError', () => assert.ifError(new Error('inner')));
show('ifError null', () => assert.ifError(null));
show('match', () => assert.match('abc', /x/));
show('match type', () => assert.match(5, /x/));
show('doesNotMatch', () => assert.doesNotMatch('abc', /b/));
show('Error in deep', () => assert.deepStrictEqual(new Error('a'), new Error('b')));

const boom = (e) => () => { throw e; };
show('throws none', () => assert.throws(() => {}));
show('throws none class', () => assert.throws(() => {}, TypeError));
show('throws none message', () => assert.throws(() => {}, undefined, 'said'));
show('throws regexp', () => assert.throws(boom(new Error('x')), /^Error: x$/));
show('throws other regexp', () => assert.throws(boom(new Error('x')), /y/));
show('throws class', () => assert.throws(boom(new TypeError('x')), TypeError));
show('throws other class', () => assert.throws(boom(new TypeError('x')), RangeError));
show('throws object', () => assert.throws(boom(Object.assign(new Error('x'), { code: 'A' })), { code: 'A', message: 'x' }));
show('throws other object', () => assert.throws(boom(Object.assign(new Error('x'), { code: 'A' })), { code: 'B', message: 'x' }));
show('throws undefined key', () => assert.throws(boom(new Error('x')), { code: undefined }));
show('throws regexp key', () => assert.throws(boom(Object.assign(new Error('x'), { n: 12 })), { n: /1/ }));
show('throws empty object', () => assert.throws(boom(new Error('x')), {}));
show('throws validate', () => assert.throws(boom(new Error('x')), (e) => e.message === 'y'));
show('throws text', () => assert.throws(boom(new Error('same')), 'same'));
show('throws not a function', () => assert.throws('x'));
show('doesNotThrow', () => assert.doesNotThrow(boom(new Error('x')), 'said'));
show('AssertionError', () => { throw new AssertionError({ actual: 1, expected: 2, operator: 'strictEqual' }); });
show('AssertionError none', () => { throw new AssertionError(); });
show('Assert', () => new assert.Assert({ diff: 'full' }).strictEqual('a'.repeat(9), 'b'));
show('Assert loose', () => new assert.Assert({ strict: false }).equal(1, '1'));
show('Assert call', () => assert.Assert());

console.log(Object.keys(assert).join(), Object.keys(assert.strict).join());
console.log(assert.strict === require('assert/strict'), assert.strict.equal === assert.strictEqual, require('assert') === assert, assert.name, assert.length);
const e = new AssertionError({ actual: 1, expected: 2, operator: 'strictEqual', message: 'm' });
console.log(strip(e.stack), require('node:util').inspect(e).split('\\n')[0]);
(async () => {
  for (const [name, fn] of Object.entries({
    rejects: () => assert.rejects(Promise.resolve(1)),
    'rejects class': () => assert.rejects(Promise.reject(new TypeError('t')), RangeError),
    'rejects ok': () => assert.rejects(async () => { throw new Error('t'); }, /t/),
    'rejects type': () => assert.rejects(5),
    'rejects sync': () => assert.rejects(() => 5),
    doesNotReject: () => assert.doesNotReject(Promise.reject(new Error('t'))),
  })) await fn().then((v) => console.log(name, 'passed', v), (e) => console.log(name, e.name, e.code, e.message));
})();
`;

export default {
  setup: { files: { 'project/main.cjs': program } },
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 1,
  code: `
require('node:child_process').execFile('node', ['main.cjs'], { maxBuffer: 1e8 }, (error, stdout, stderr) =>
  console.log(stdout + stderr + (error?.code ?? 0)));
`,
} satisfies ParityCase;
