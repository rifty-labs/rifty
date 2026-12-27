import { readFileSync } from 'node:fs';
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
// Real Node v24.16.0's `npx mocha equal.test.js` of the same file, times dropped.
const report = (name: string) =>
  readFileSync(new URL(`../fixtures/assert-report/${name}`, import.meta.url), 'utf8');
const FAILS = `const assert = require('node:assert');
assert.deepStrictEqual({ port: 1, host: 'a' }, { port: 2, host: 'a' });
`;
/** Node v24.16.0's lines at a terminal; none of the colours into a file. */
const DIFF = [
  '\x1b[32m+ actual\x1b[39m \x1b[31m- expected\x1b[39m',
  '',
  '\x1b[39m  {',
  "\x1b[39m    host: 'a',",
  '\x1b[32m+\x1b[39m   port: 1',
  '\x1b[31m-\x1b[39m   port: 2',
  '\x1b[39m  }',
].join('\n');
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

test('mocha 12 runs by its command line and reports node:assert as in Node; histograms too', async ({
  page,
}) => {
  await gotoHarness(page);
  const result = await page.evaluate(
    async ({ fixtureUrl, mochaTest, asserts, fails, monitor, lockFile }) => {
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
            '/equal.test.js': asserts,
            '/fails.cjs': fails,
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
          asserts: await run(
            'npx mocha equal.test.js > mocha.txt 2> err.txt; echo "exit $?" >> mocha.txt; cat mocha.txt',
          ),
          terminal: await run('node fails.cjs'),
          file: await run('node fails.cjs 2> report.txt; cat report.txt'),
          monitor: await run('node monitor.mjs -p 80 in.txt'),
        };
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    {
      fixtureUrl: sealedWorkbenchFixtureUrl,
      mochaTest: MOCHA_TEST,
      asserts: report('equal.test.js'),
      fails: FAILS,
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
  const text = (out: string) => out.replaceAll('\r', '');
  // Without the times and the frame of the timers below the test: `node:internal/timers` in Node,
  // rifty's own file here.
  const lines = (out: string) =>
    text(out)
      .split('\n')
      .filter((line) => !/processImmediate|Immediate.*timers|port1\.onmessage/.test(line))
      .map((line) => line.replace(/ \(\d+ms\)/, ''));
  expect(lines(result.asserts.out)).toEqual(lines(`${report('mocha.txt')}exit 10\n`));
  expect(result.terminal.exit).toBe(1);
  expect(text(result.terminal.out)).toContain(DIFF);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the colours themselves
  expect(text(result.file.out)).toContain(DIFF.replaceAll(/\x1b\[\d+m/g, ''));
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
