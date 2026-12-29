const assert = require('node:assert/strict');
const test = require('node:test');
const { total } = require('../src/price.js');

test('one of each', () => {
  assert.deepEqual(total([{ price: 250, quantity: 1 }], 10), { sum: 250, off: 25 });
});

test('two of a kind', () => {
  assert.deepEqual(total([{ price: 250, quantity: 2 }], 10), { sum: 500, off: 50 });
});

test('in euros', { skip: 'no rates' }, () => {});
