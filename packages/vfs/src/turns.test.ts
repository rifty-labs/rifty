import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

it.each([
  ['beside a program', false, 8],
  ['alone', true, 100],
])('%s the thread is held no longer than that', async (_name, alone, ms) => {
  let now = 0;
  // Read at load, before a program's own globals.
  vi.resetModules();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { takeTurns } = await import('./turns.ts');
  const turn = takeTurns(() => alone);
  now = ms - 1;
  expect(turn()).toBeUndefined();
  now = ms;
  const given = turn();
  expect(given).toBeInstanceOf(Promise);
  now = 1000;
  await given;
  // Counted anew from the return.
  now = 1000 + ms - 1;
  expect(turn()).toBeUndefined();
});
