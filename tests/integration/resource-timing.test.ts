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
