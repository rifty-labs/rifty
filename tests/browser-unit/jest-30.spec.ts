/**
 * jest 30 and ts-jest in the Workbench report what native Node's report on the same files: passed and
 * failed tests, the place and the difference of each, a type error, a syntax error, the coverage.
 *
 * jest 30 resolves through `unrs-resolver`, which installs its WASI build at jest's first start. A lock
 * lane has no live registry, so the lock has it; native jest takes the binding of its own platform.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

/** `node:assert`'s own failures: jest quotes the program's line, no frame of rifty's. */
const ASSERTS = join(process.cwd(), 'tests/fixtures/assert-report/equal.test.js');
const LINES = ['npx jest', 'npx jest --runInBand --coverage', 'npm test -- -t typed'];

test('jest 30 and ts-jest report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = {
    ...(await projectFiles('jest-30')),
    // Not fixtures: the linter reads those.
    'syntax.test.cjs': "test('is not run', () => {\n  const = 1;\n});\n",
    'syntax-call.test.cjs': "test('is not run', () => {\n  expect(1).toBe(1\n});\n",
    'syntax-const.test.cjs': 'const answer\nexpect(answer).toBe(1);\n',
    'equal.test.js': await readFile(ASSERTS, 'utf8'),
  };
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected[0]?.err.at(-1)).toContain('Tests:       15 failed, 9 passed, 24 total');
  expect(await runsInWorkbench(page, 'jest-30', files, LINES)).toEqual(expected);
});

test('ES module tests report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('jest-30-esm', 'bu-jest-30');
  const esm = 'NODE_OPTIONS="--experimental-vm-modules --no-warnings" npx jest -c esm.config.json';
  const lines = [esm, `${esm} --coverage`, 'npx jest -c esm.config.json'];
  const expected = await runsInNode(files, lines, baseURL);
  expect(expected[0]?.err.at(-1)).toContain('Tests:       2 failed, 4 passed, 6 total');
  expect(await runsInWorkbench(page, 'jest-30-esm', files, lines)).toEqual(expected);
});
