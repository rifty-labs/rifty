import { expect, test } from 'vitest';
import { Unit, sum } from './sum';

test('adds', () => {
  expect(sum(Unit.One, 2)).toBe(3);
});
