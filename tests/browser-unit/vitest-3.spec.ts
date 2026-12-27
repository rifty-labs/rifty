/**
 * Vitest 3 as it comes (`"vitest": "3.2.7"`, no pin beside it) in the Workbench terminal: its default
 * pool, `forks`, is tinypool over `child_process.fork` and a `MessageChannel`. `REPORT` is the output
 * of Node 24.16.0 on the same files and lock, masked as below.
 */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const FILES = {
  '/src/sum.ts': 'export const sum = (a: number, b: number): number => a + b;\n',
  '/src/sum.test.ts': `import { expect, test, vi } from 'vitest';
import { sum } from './sum';

test('adds', () => {
  expect(sum(1, 2)).toBe(3);
});

test('mocks and waits', async () => {
  const seen = vi.fn();
  await new Promise((resolve) => setTimeout(resolve, 5));
  seen(sum(2, 2));
  expect(seen).toHaveBeenCalledWith(4);
});
`,
  '/src/broken.test.ts': `import { expect, test } from 'vitest';
import { sum } from './sum';

test('is wrong', () => {
  expect(sum(1, 2)).toBe(4);
});
`,
};

const REPORT = `
 RUN  v3.2.7 /home/project

 ❯ src/broken.test.ts (1 test | 1 failed) #ms
   × is wrong #ms
     → expected 3 to be 4 // Object.is equality
 ✓ src/sum.test.ts (2 tests) #ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/broken.test.ts > is wrong
AssertionError: expected 3 to be 4 // Object.is equality

- Expected
+ Received

- 4
+ 3

 ❯ src/broken.test.ts:5:21
      3|${' '}
      4| test('is wrong', () => {
      5|   expect(sum(1, 2)).toBe(4);
       |                     ^
      6| });
      7|${' '}

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 2 passed (3)
   Start at  #
   Duration  #

`;
const PASSED = `
 RUN  v3.2.7 /home/project

 ✓ src/sum.test.ts (2 tests) #ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  #
   Duration  #

`;
/**
 * Colours, times and the order of the two files (each runs in a process of its own); `eval` is the
 * frame name of code `vm` ran (compat modules.md, "Host-realm frame shape").
 */
const masked = (text: string): string => {
  const lines = stripVTControlCharacters(text)
    .replace(' ❯ eval src/', ' ❯ src/')
    .replace(/\b\d+ms$/gmu, '#ms')
    .replace(/^( {3}(?:Start at|Duration) {2}).*$/gmu, '$1#')
    .split('\n');
  const passed = lines.indexOf(' ✓ src/sum.test.ts (2 tests) #ms');
  const failed = lines.findIndex((line) => line.startsWith(' ❯ src/broken.test.ts (1 test'));
  if (passed !== -1 && passed < failed) lines.splice(failed + 2, 0, ...lines.splice(passed, 1));
  return lines.join('\n');
};

test('vitest 3 runs a project in its default pool and in `threads` as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-vitest-3',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'vitest-3',
      templateId: 'browser-unit:vitest-3',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-vitest-3/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-vitest-3'),
        ...FILES,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/src/sum.ts',
    },
  });
  const run = async (line: string) => {
    const { exit } = await execLine(page, `${line} > out.txt 2>&1`);
    return { exit, out: masked((await execLine(page, 'cat out.txt')).out) };
  };
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    expect(await run('npx vitest run')).toEqual({ exit: 1, out: REPORT });
    expect(await run('npx vitest run src/sum.test.ts')).toEqual({ exit: 0, out: PASSED });
    // A file waits for a fork: nothing but the pool's `'message'` listener holds the process then.
    const queued = await run('npx vitest run --poolOptions.forks.maxForks=1');
    expect(queued).toEqual({ exit: 1, out: REPORT });
    // tinypool over `worker_threads`: a `MessageChannel` for each run, its ends in two threads.
    expect(await run('npx vitest run --pool=threads')).toEqual({ exit: 1, out: REPORT });
    expect(await run('npx vitest run --pool=threads src/sum.test.ts')).toEqual({
      exit: 0,
      out: PASSED,
    });
  } finally {
    await closeOwner(page);
  }
});
