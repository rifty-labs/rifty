// What is kept for another run holds no counter, and one measurement's text is not another's.
import { afterEach, expect, it } from 'vitest';
import { analyzedCjsSource } from '../module-loader/cjs-source-rewrite.ts';
import { analyzeCjsSource, compiledCjs } from '../module-loader/cjs.ts';
import { createEsmTransformCache } from '../module-loader/esm-transform-cache.ts';
import type { EsmTransformStore } from '../module-loader/esm-transform-store.ts';
import { startPreciseCoverage, stopPreciseCoverage, takePreciseCoverage } from './profiler.ts';

afterEach(stopPreciseCoverage);
const SOURCE =
  "import { sep } from 'node:path';\nexport function f(x) { return x ? sep : import('x'); }\n";
const counted = (text: string) => /ª\.k\[/.test(text);
function store() {
  const kept = new Map<string, unknown>();
  const made: EsmTransformStore = {
    get: (id, source, marks) => structuredClone(kept.get(`${id} ${marks} ${source}`)) as never,
    put: (id, source, marks, record) =>
      void kept.set(`${id} ${marks} ${source}`, structuredClone(record)),
  };
  return { made, text: () => JSON.stringify([...kept.values()]), size: () => kept.size };
}

it.each([
  [true, false],
  [false, true],
])('kept with coverage %s, read with %s', (first, second) => {
  const { made, text, size } = store();
  const bodies = [first, second].map((on) => {
    if (on) startPreciseCoverage();
    else stopPreciseCoverage();
    return createEsmTransformCache(made).prepare(SOURCE, '/a.mjs').transformed.body;
  });
  expect(size()).toBe(1);
  expect(counted(text())).toBe(false);
  expect(bodies.map(counted)).toEqual([first, second]);
});
it('one realm: on, off and on again', () => {
  const cache = createEsmTransformCache(undefined);
  const body = () => counted(cache.prepare(SOURCE, '/a.mjs').transformed.body);
  const seen = [body()];
  startPreciseCoverage();
  seen.push(body());
  stopPreciseCoverage();
  seen.push(body());
  startPreciseCoverage();
  seen.push(body());
  expect(seen).toEqual([false, true, false, true]);
});
it('a CommonJS analysis made ahead', () => {
  const source = 'module.exports = (x) => x ? 1 : import("y");';
  startPreciseCoverage();
  const analysis = analyzeCjsSource(source, '/a.cjs');
  expect(counted(JSON.stringify(analysis))).toBe(false);
  expect(counted(analyzedCjsSource(source, analysis).source)).toBe(false);
  expect(counted(analyzedCjsSource(source, analysis, '/a.cjs').source)).toBe(true);
  expect(takePreciseCoverage()).toEqual([]); // compiled, not run
  expect(typeof compiledCjs).toBe('function');
});
