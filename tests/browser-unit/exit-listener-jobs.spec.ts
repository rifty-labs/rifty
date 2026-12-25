import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';
import { exitListenerJobCases } from './fixtures/exit-listener-jobs-programs.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';
import { lifecycleRows, runLifecycleOracle } from './fixtures/process-lifecycle-cases.ts';

test("the jobs an 'exit' listener queues run before the process ends, as in live Node", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'exit-listener-jobs',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const testCase of exitListenerJobCases) {
      const oracle = await runLifecycleOracle(testCase);
      if (testCase.fatal !== undefined) expect(oracle.stderr).toContain(testCase.fatal);
      for (const [path, content] of Object.entries(testCase.files))
        await writeOwnerFile(page, `/scratch/${path}`, content);
      const line = testCase.line ?? `node ${testCase.nodeArgv.join(' ')}`;
      const run = await runOwnerCommand(page, line, 60_000);
      const out = stripVTControlCharacters(run.out);
      expect
        .soft(
          {
            rows: lifecycleRows(out),
            exit: run.exit,
            fatal: testCase.fatal === undefined || out.includes(testCase.fatal),
          },
          `${testCase.name} vs Node ${oracle.version}\n${out}`,
        )
        .toEqual({ rows: lifecycleRows(oracle.stdout), exit: oracle.code, fatal: true });
    }
    expect((await readOwnerFile(page, '/scratch/saved.txt')).text).toBe('saved');
  } finally {
    await closeOwner(page);
  }
});

// Reading: Node 24.16.0, listr2 11.4.1, 3 runs, 2026-12-24.
test('a listr2 clean-up started by an exit listener runs to its last line', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'exit-listener-jobs-packages',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'exit-listener-jobs',
      templateId: 'browser-unit:exit-listener-jobs',
      files: {
        '/package.json': '{"name":"bu-exit-listener-jobs","private":true}\n',
        '/listr.mjs': `import { Listr } from 'listr2';
process.on('exit', () => {
  const tasks = new Listr([{ title: 'clean up', task: () => {} }], { renderer: 'simple' });
  tasks.run().then(() => console.log('L|tasks done'));
});`,
        ...registryLockFile('/package-lock.json', 'bu-exit-listener-jobs'),
      },
      dependencies: { listr2: '11.4.1' },
      firstMaterialization: { kind: 'install' },
      entryPath: '/listr.mjs',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const listr = await execLine(page, 'node listr.mjs');
    expect(lifecycleRows(listr.out), listr.out).toEqual(['L|tasks done']);
    expect(listr.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
