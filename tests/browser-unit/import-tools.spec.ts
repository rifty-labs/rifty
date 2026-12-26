/** tsx, mocha, drizzle-kit and Sentry, installed from npm, in the Workbench terminal. */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { dense, importToolsFiles, importToolsRuns, toldCount } from '../fixtures/import-tools.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

test('programs started with node --import run as in Node', async ({ page }) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-import-tools',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'import-tools',
      templateId: 'browser-unit:import-tools',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-import-tools/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-import-tools'),
        ...Object.fromEntries(
          Object.entries(importToolsFiles).map(([name, text]) => [`/${name}`, text]),
        ),
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/run.mjs',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [line, [text, told]] of importToolsRuns) {
      const { exit, out } = await execLine(page, line);
      expect.soft(exit, `${line}\n${out}`).toBe(0);
      expect.soft(dense(out), line).toContain(dense(text));
      expect.soft(toldCount(out), `${line}\n${out}`).toBe(told);
    }
  } finally {
    await closeOwner(page);
  }
});
