/**
 * V8's coverage, the default of Vitest and `coverageProvider: 'v8'` of jest, over rifty's
 * `inspector.Session`: the table, `lcov.info` and `coverage-final.json` are native Node's to the byte. And the files
 * of `NODE_V8_COVERAGE`; c8 over them, with and without isolation: `foreground-child.spec.ts`.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const FILES = 'cat coverage/lcov.info coverage/coverage-final.json';
const VITEST = 'npx vitest run --coverage';
const LINES = [
  ...[VITEST, `${VITEST} --pool=threads`, `${VITEST} --no-isolate --maxWorkers=1`],
  ...['npx jest --coverage', 'npx jest --coverage --runInBand'],
];

test("Vitest, jest and `NODE_V8_COVERAGE` measure V8's coverage as in Node", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files = await projectFiles('coverage-v8');
  const lines = [...LINES.flatMap((line) => [line, FILES, 'rm -r coverage']), 'node processes.cjs'];
  const inNode = await runsInNode(files, lines, baseURL);
  expect(inNode[0]?.out).toMatch(/shapes\.ts +\| +\d/);
  expect(inNode[1]?.out).toContain('SF:shapes.ts');
  expect(inNode.at(-1)?.out).toContain(' child 0 | number | pick.cjs');
  const inWorkbench = await runsInWorkbench(page, 'coverage-v8', files, lines);
  // Test files finish in any order.
  const sorted = (runs: typeof inNode) =>
    runs.map((run) => ({ ...run, out: run.out.split('\n').sort() }));
  expect(sorted(inWorkbench)).toEqual(sorted(inNode));
});
