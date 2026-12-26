import assert from 'node:assert';

interface Sum {
  a: number;
}

describe('sum', () => {
  it('adds', () => {
    const sum: Sum = { a: 1 };
    assert.equal(sum.a, 2);
  });
});
