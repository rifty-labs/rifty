import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';

// mocha 12 reads its command line with `util.parseArgs`.
const MOCHA_TEST = `const assert = require('node:assert');
describe('sum', () => {
  it('adds', () => assert.equal(1 + 1, 2));
  it('waits', () => new Promise((resolve) => setTimeout(resolve, 5)));
  it('fails', () => assert.equal(1, 2));
});
`;
// The bounds an 80 ms block forces on any host clock and timer.
const MONITOR = `import { createHistogram, monitorEventLoopDelay } from 'node:perf_hooks';
import inspector from 'node:inspector';
import { parseArgs } from 'node:util';
console.log(JSON.stringify(parseArgs({ allowPositionals: true, options: { port: { type: 'string', short: 'p' } } })));
const samples = createHistogram();
for (let i = 1; i <= 1000; i++) samples.record(i * 1000);
console.log([samples.mean, samples.stddev, samples.percentile(99), typeof inspector.url()].join());
const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();
setTimeout(() => {
  const end = Date.now() + 80;
  while (Date.now() < end);
  setTimeout(() => console.log([delay.count > 1, delay.max >= 60e6, delay.min > 0].join()), 40);
}, 40);
`;

test('mocha 12 runs by its command line; histograms read as in Node', async ({ page }) => {
  await gotoHarness(page);
  const result = await page.evaluate(
    async ({ fixtureUrl, mochaTest, monitor, lockFile }) => {
      const fixture = (await import(/* @vite-ignore */ fixtureUrl)) as typeof SealedFixture;
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'mocha-parse-args',
        persistence: 'ephemeral',
        plan: {
          kind: 'node-cli',
          id: 'scratch',
          starterId: 'mocha-parse-args',
          templateId: 'mocha-parse-args-v1',
          files: {
            '/package.json': `${JSON.stringify({
              name: 'mocha-cli',
              private: true,
              devDependencies: { mocha: '12.0.3' },
            })}\n`,
            ...lockFile,
            '/test/sum.cjs': mochaTest,
            '/monitor.mjs': monitor,
          },
          firstMaterialization: { kind: 'install' },
          entryPath: '/monitor.mjs',
        },
      });
      try {
        const install = await fixture.executeProjectLine('npm install');
        if (install.exit !== 0) throw new Error(install.out);
        const run = async (line: string) => {
          const { exit, out } = await fixture.executeProjectLine(line);
          return { exit, out };
        };
        return {
          grep: await run('npx mocha test/sum.cjs --reporter tap --fgrep adds'),
          all: await run('npx mocha test/sum.cjs -R tap'),
          monitor: await run('node monitor.mjs -p 80 in.txt'),
        };
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    {
      fixtureUrl: sealedWorkbenchFixtureUrl,
      mochaTest: MOCHA_TEST,
      monitor: MONITOR,
      lockFile: registryLockFile('/package-lock.json', 'bu-mocha'),
    },
  );

  expect(result.grep.exit, result.grep.out).toBe(0);
  expect(result.grep.out).toContain('ok 1 sum adds');
  expect(result.grep.out).toContain('# tests 1');
  expect(result.all.exit, result.all.out).toBe(1);
  expect(result.all.out).toContain('not ok 3 sum fails');
  expect(result.all.out).toContain('# pass 2');
  // Node v24.16.0's readings of the same samples.
  expect(result.monitor.out.replaceAll('\r', '').trim()).toBe(
    [
      '{"values":{"port":"80"},"positionals":["in.txt"]}',
      '500504.858,288675.7778924755,990207,undefined',
      'true,true,true',
    ].join('\n'),
  );
  expect(result.monitor.exit).toBe(0);
});
