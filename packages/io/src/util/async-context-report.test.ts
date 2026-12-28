// Whose store an uncaught error's report reads (ADR-0636). The programs: node-file rows `uncaught-store-*`.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { asyncContext, bindFrame, runInFrame, runReport } from './async-context.ts';

const inner = { name: 'inner' };
const outer = { name: 'outer' };
const fail = (): never => {
  throw new Error('thrown');
};
const told = (): unknown => runReport(() => asyncContext.c);
let active = false;

beforeEach(() => {
  active = asyncContext.active;
  asyncContext.active = true;
});
afterEach(async () => {
  await null;
  asyncContext.active = active;
});

it('reads the innermost callback the error left, once', () => {
  expect(() =>
    runInFrame(outer, () => runInFrame(inner, fail, undefined, []), undefined, []),
  ).toThrow();
  expect(told()).toBe(inner);
  expect(told()).toBe(asyncContext.c);
});

it('is of the callback that threw last when an earlier throw was caught in the same job', () => {
  expect(() => runInFrame(inner, fail, undefined, [])).toThrow();
  expect(() => runInFrame(outer, fail, undefined, [])).toThrow();
  expect(told()).toBe(outer);
});

it('forgets a caught throw as the job ends', async () => {
  expect(() => runInFrame(inner, fail, undefined, [])).toThrow();
  await null;
  await null;
  expect(told()).toBe(asyncContext.c);
});

it('leaves to its caller what a callback called from the program throws', () => {
  const bound = runInFrame(inner, () => bindFrame(fail, true), undefined, []) as () => void;
  const caller = (): void => {
    try {
      bound();
    } catch {}
    fail();
  };
  expect(() => runInFrame(outer, caller, undefined, [])).toThrow();
  expect(told()).toBe(outer);
});
