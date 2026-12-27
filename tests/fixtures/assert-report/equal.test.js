const assert = require('node:assert');
const strict = require('node:assert/strict');

it('equal', () => {
  assert.equal(1, 2);
});
it('strictEqual of texts', () => {
  assert.strictEqual('one\ntwo\nthree', 'one\n2\nthree');
});
it('deepStrictEqual', () => {
  assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] });
});
it('strict.equal', () => {
  strict.equal(1, '1');
});
it('strict.deepEqual', () => {
  strict.deepEqual(new Map([['a', 1]]), new Map([['a', 2]]));
});
it('ok quotes the call', () => {
  assert(1 > 2);
});
it('own message', () => {
  assert.equal(1, 2, 'one is not two');
});
it('throws: another message', () => {
  assert.throws(
    () => {
      throw new Error('x');
    },
    { message: 'y' },
  );
});
it('throws: anchored RegExp', () => {
  assert.throws(() => {
    throw new Error('x');
  }, /^Error: x$/);
});
it('does not throw', () => {
  assert.throws(() => {});
});
it('rejects', async () => {
  await assert.rejects(Promise.resolve(1));
});
