import { afterAll, beforeAll, describe, expect, it } from 'vitest';

console.log('import a.check.ts'); // the file's own import, for the `start` line's order

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('a one', () => expect(1).toBe(1));
it('a two', () => expect(2).toBe(2));

// Hook seconds the report records (run-vitest-shard.test.ts).
describe('a hooks', () => {
  beforeAll(() => sleep(300));
  afterAll(() => sleep(150));
  it('a three', () => expect(3).toBe(3));
});
