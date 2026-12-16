import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import oracle from '../integration/fixtures/lightningcss-overlap/native.json' with { type: 'json' };
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, readOwnerFile } from './fixtures.ts';

test('installed lightningcss keeps CSS module exports when the first of two suspended reads finishes first', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-lightningcss-overlap',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'lightningcss-overlap',
      templateId: 'browser-unit:lightningcss-overlap',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-vite-8.4.1/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-vite-8.4.1'),
        '/overlap.cjs': readFileSync(
          new URL('../integration/fixtures/lightningcss-overlap/overlap.cjs', import.meta.url),
          'utf8',
        ),
        '/run.mjs': `import * as css from 'lightningcss';
          import overlap from './overlap.cjs';
          import { writeFileSync } from 'node:fs';
          writeFileSync('result.json', JSON.stringify(await overlap(css, 'first finishes first')));`,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/run.mjs',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const run = await execLine(page, 'node run.mjs');
    expect(run.exit, run.out).toBe(0);
    const result = await readOwnerFile(page, '/scratch/result.json');
    expect(result.ok, result.error).toBe(true);
    expect(JSON.parse(result.text)).toEqual(oracle['first finishes first']);
  } finally {
    await closeOwner(page);
  }
});
