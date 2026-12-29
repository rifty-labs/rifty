/**
 * `npm test` = `node --test` in an Express project on the Workbench: the report, its order, its
 * colours in the terminal and the exit code are native Node's, with a test that fails.
 */
import { expect, test } from '@playwright/test';
import {
  type TestRun,
  nativeRuns,
  nodeTestProject,
  plainRun,
} from '../fixtures/node-test-project.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const LINES = ['npm test', 'node --test --test-reporter=tap', 'node --test --test-isolation=none'];

test('npm test = node --test reports a failing test as native Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await nodeTestProject();
  const native = await nativeRuns(files, `${baseURL}/npm-registry/`, LINES);
  expect(native.runs[0]).toMatchObject({ exit: 1, err: '' });
  expect(native.runs[0]?.out).toContain('ℹ pass 9\nℹ fail 1');

  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-node-test-project',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'node-test-project',
      templateId: 'browser-unit:node-test-project',
      files: Object.fromEntries(Object.entries(files).map(([path, text]) => [`/${path}`, text])),
      firstMaterialization: { kind: 'install' },
      entryPath: '/src/app.js',
    },
  });
  try {
    const install = await execLine(page, 'npm install --no-audit --no-fund');
    expect(install.exit, install.out).toBe(0);
    const root = (await execLine(page, 'pwd')).out.trim();
    const read = async (path: string) => (await execLine(page, `cat ${path}`)).out;
    const runs: TestRun[] = [];
    for (const line of LINES) {
      const { exit } = await execLine(page, `${line} > /tmp/out.txt 2> /tmp/err.txt`);
      runs.push(
        plainRun({ exit, out: await read('/tmp/out.txt'), err: await read('/tmp/err.txt') }, root),
      );
    }
    // One stream there: Node's stderr is empty.
    const { exit, out } = await execLine(page, 'npm test');
    const terminal = plainRun({ exit, out, err: '' }, root);
    for (const [index, line] of LINES.entries())
      expect.soft(runs[index], line).toEqual(native.runs[index]);
    expect.soft(terminal, 'npm test in the terminal').toEqual(native.terminal);
  } finally {
    await closeOwner(page);
  }
});
