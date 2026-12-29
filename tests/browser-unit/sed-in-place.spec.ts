import { expect, test } from '@playwright/test';
import { buildLine, checkInstall, editManifest, sedFiles } from '../fixtures/sed-in-place.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

test('npm builds es.js in place and Files and npm install see a terminal manifest edit', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'sed-in-place',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    for (const [path, body] of Object.entries(sedFiles))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    expect(await execLine(page, buildLine)).toEqual({ exit: 0, out: 'self.answer = 42;\n' });
    const version = () =>
      page.evaluate(async (url) => {
        const fixture = await import(/* @vite-ignore */ url);
        return fixture
          .currentProject()
          .files.snapshot()
          .entries.find((entry: { path: string }) => entry.path === '/package.json')?.version;
      }, sealedWorkbenchFixtureUrl);
    const before = await version();
    expect(before).toBeDefined();
    expect(await execLine(page, editManifest)).toEqual({ exit: 0, out: '' });
    const after = await version();
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    expect((await readOwnerFile(page, '/scratch/package.json')).text).toBe(
      sedFiles['package.json'].replace('file:absent', 'file:dep'),
    );
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    expect(await execLine(page, checkInstall)).toEqual({ exit: 0, out: 'installed\n' });
  } finally {
    await closeOwner(page);
  }
});
