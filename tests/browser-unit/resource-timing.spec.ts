import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { fetchProgram, oracle, timingProgram, undiciFiles } from './fixtures/resource-timing.ts';

test('resource timeline and pnpm Undici match Node in Workbench', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'resource-timing',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [name, code] of Object.entries({
      'timing.cjs': timingProgram,
      'fetch.cjs': fetchProgram,
    })) {
      if (name === 'fetch.cjs')
        for (const [path, source] of Object.entries(undiciFiles()))
          await writeOwnerFile(page, `/scratch/${path}`, source);
      await writeOwnerFile(page, `/scratch/${name}`, code);
      const result = await execLine(page, `node ${name}`);
      expect(result.exit, result.out).toBe(0);
      expect(result.out.replaceAll('\r', '').trim()).toBe(oracle(code).trim());
    }
  } finally {
    await closeOwner(page);
  }
});
