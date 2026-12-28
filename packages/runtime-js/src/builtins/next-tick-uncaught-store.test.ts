/** Whose `AsyncLocalStorage` store an uncaught error of a tick is told in (ADR-0636). */
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { riftyProcess } from './process.ts';

let active = false;
beforeEach(() => {
  active = asyncContext.active;
  asyncContext.active = true;
});
afterEach(() => {
  asyncContext.active = active;
});

it('a throw the program caught before a tick is not the tick’s', async () => {
  const own = {};
  const told: unknown[] = [];
  const listener = () => told.push(asyncContext.c);
  riftyProcess.on('uncaughtException', listener);
  const fail = () => {
    throw new Error('x');
  };
  await new Promise<void>((done) => {
    riftyProcess.nextTick(() => {
      runInFrame(own, () => riftyProcess.nextTick(fail), undefined, []);
      riftyProcess.nextTick(() => done());
      expect(() => runInFrame({}, fail, undefined, [])).toThrow('x');
    });
  });
  riftyProcess.off('uncaughtException', listener);
  expect(told).toEqual([own]);
  expect(told[0]).toBe(own);
});
