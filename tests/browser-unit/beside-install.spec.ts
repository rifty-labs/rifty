import { expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { FILES, holdMs } from './fixtures/beside-install.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

for (const whose of ['own', 'terminal'] as const)
  test(`a server answers and writes files while npm downloads: ${whose} install`, async ({
    page,
  }) => {
    let letGo!: () => void;
    const { downloading } = await holdMs(
      page,
      new Promise<void>((resolve) => {
        letGo = resolve;
      }),
    );
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'beside-install',
      template: 'hidden-empty',
      registryOrigin: new URL(registryUpstream({})).origin,
    });
    const rounds = async () => Number((await readOwnerFile(page, '/scratch/rounds.txt')).text);
    try {
      for (const [name, text] of Object.entries(FILES))
        await writeOwnerFile(page, `/scratch/${name}`, text);
      const server = execLine(page, `node server.cjs ${whose}`);
      let install: Promise<number | null> | undefined;
      if (whose === 'terminal') {
        await expect.poll(rounds, { timeout: 30_000 }).toBeGreaterThan(0);
        install = page.evaluate(async (url) => {
          const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
          const terminal = fixture.currentProject().terminals.open();
          const run = terminal.run('npm install');
          const { code } = await run.exited;
          await run.close();
          await terminal.close();
          return code;
        }, sealedWorkbenchFixtureUrl);
      }
      await downloading;
      const before = await rounds();
      await expect.poll(rounds).toBeGreaterThan(before + 5);
      letGo();
      if (install) {
        expect(await install).toBe(0);
        await writeOwnerFile(page, '/scratch/stop.txt', '');
      }
      const { exit, out } = await server;
      expect(out).toBe(install ? '' : 'installed 3600000\n');
      expect(exit).toBe(0);
      expect((await readOwnerFile(page, '/scratch/node_modules/ms/package.json')).ok).toBe(true);
    } finally {
      letGo();
      await closeOwner(page);
    }
  });
