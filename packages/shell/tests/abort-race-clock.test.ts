import { afterEach, expect, it, vi } from 'vitest';
import { ABORTED, abortRace } from '../src/abort-race.ts';

afterEach(() => vi.unstubAllGlobals());

it('a race begun after the abort settles under a program’s fake queueMicrotask', async () => {
  const over = new AbortController();
  over.abort();
  vi.stubGlobal('queueMicrotask', () => {});
  const ended = abortRace(over.signal).race(new Promise(() => {}));
  const late = new Promise((resolve) => setTimeout(resolve, 50, 'nothing'));
  expect(await Promise.race([ended, late])).toBe(ABORTED);
});
