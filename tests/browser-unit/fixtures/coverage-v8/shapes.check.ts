import { expect, test } from 'vitest';
import { Kind, Shape, sizes } from './shapes.ts';

test('shapes', async () => {
  expect(new Shape(Kind.Square).get()).toBe(2);
  const all: number[] = [];
  for await (const size of sizes(5)) all.push(size);
  expect(all).toEqual([0, 2]);
});
