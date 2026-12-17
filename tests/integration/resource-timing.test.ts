import { spawn } from '@riftydev/runtime-js/builtins/child_process';
import { writeFileSync } from '@riftydev/runtime-js/builtins/fs';
import '@riftydev/runtime-js/loader';
import { expect, it } from 'vitest';
import { oracle, timingProgram } from '../browser-unit/fixtures/resource-timing.ts';

it('each same-realm child owns its resource timeline, constructors and callback turn', async () => {
  writeFileSync('/timing.cjs', timingProgram);
  writeFileSync(
    '/entry.cjs',
    `
    const h = require('perf_hooks');
    if (performance !== h.performance || PerformanceObserver !== h.PerformanceObserver) throw Error('entry identities');
    require('module').createRequire('/entry.cjs')('./timing.cjs');
    if (performance.getEntriesByType('resource').length !== 1) throw Error('dependency timeline');
  `,
  );
  const expected = oracle(timingProgram);
  await Promise.all(
    [1, 2].map(async () => {
      const child = spawn('node', ['/entry.cjs']);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      const code = await new Promise((resolve) => child.once('close', resolve));
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      expect(stdout).toBe(expected);
    }),
  );
});

it('dynamic code and sloppy this see only the running child’s timeline', async () => {
  const probe = `
    const realm = Function('return this')();
    const p = require('perf_hooks').performance;
    const e = realm.performance.markResourceTiming({}, 'child-resource', 'fetch', global, '');
    process.stdout.write(JSON.stringify([p === realm.performance, e instanceof realm.PerformanceResourceTiming,
      (function () { return this })().performance === p, p.getEntriesByType('resource').length]) + '\\n');
  `;
  writeFileSync('/dynamic.cjs', probe);
  writeFileSync(
    '/owner.cjs',
    `
    ${probe}
    setImmediate(() => require('module').createRequire('/owner.cjs')('./dynamic.cjs'));
  `,
  );
  const expected = oracle(`{ ${probe} } setImmediate(() => { ${probe} });`);
  const parent = performance;
  const before = parent.getEntriesByType('resource');
  const children = [1, 2].map(async () => {
    const child = spawn('node', ['/owner.cjs']);
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      expect(performance).toBe(parent);
      stdout += String(chunk);
    });
    const code = await new Promise((resolve) => child.once('close', resolve));
    return { code, stdout };
  });
  expect(await Promise.all(children)).toEqual(Array(2).fill({ code: 0, stdout: expected }));
  expect(parent.getEntriesByType('resource')).toEqual(before);
});
