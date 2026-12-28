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
import { registryLockFile } from '../registry-locks/locks.ts';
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
  expect(expected[0]?.err.at(-1)).toContain('Tests:       15 failed, 8 passed, 23 total');
  expect(await runsInWorkbench(page, 'jest-30', files, LINES)).toEqual(expected);
});

test('jest -o runs only tests of modified and new files in a Git worktree', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const project = await projectFiles('jest-30');
  const files = {
    'package.json': project['package.json']!,
    ...registryLockFile('package-lock.json', 'bu-jest-30'),
    '.gitignore': 'node_modules/\n.npm-cache/\nout.txt\nerr.txt\n',
    'library.js': 'module.exports=1\n',
    'library.test.js': "test('changed',()=>expect(require('./library')).toBe(2))\n",
    'other.test.js': "test('unchanged',()=>{throw new Error('should not run')})\n",
  };
  const setup =
    'git init -q && git config user.name Test && git config user.email t@example.com && echo base >tracked.txt && git add tracked.txt .gitignore library.js library.test.js other.test.js package.json && git commit -qm base';
  const line = `${setup} && echo module.exports=2 >library.js && echo "test('new',()=>expect(1).toBe(1))" >added.test.js && npx jest -o --runInBand`;
  const expected = await runsInNode(files, [line], baseURL);
  expect(expected[0]?.exit, JSON.stringify(expected)).toBe(0);
  expect(expected[0]?.err.join(' ')).toContain('2 passed, 2 total');
  expect(await runsInWorkbench(page, 'jest-30', files, [line])).toEqual(expected);
});
