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
import { FILES, PLACING, holdMs, publishMany } from './fixtures/beside-install.ts';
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
      const beside = (line: string) =>
        page.evaluate(
          async ({ url, line }) => {
            const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
            const terminal = fixture.currentProject().terminals.open();
            const run = terminal.run(line);
            const { code } = await run.exited;
            await run.close();
            await terminal.close();
            return code;
          },
          { url: sealedWorkbenchFixtureUrl, line },
        );
      let install: Promise<number | null> | undefined;
      if (whose === 'terminal') {
        await expect.poll(rounds, { timeout: 30_000 }).toBeGreaterThan(0);
        install = beside('npm install');
      }
      await downloading;
      const before = await rounds();
      const cached = beside('node cache.cjs deps');
      await expect
        .poll(async () => (await readOwnerFile(page, '/scratch/began.txt')).ok)
        .toBe(true);
      await expect.poll(rounds).toBeGreaterThan(before + 25);
      expect((await readOwnerFile(page, '/scratch/node_modules/.vite/deps')).ok).toBe(false);
      letGo();
      if (install) {
        expect(await install).toBe(0);
        await writeOwnerFile(page, '/scratch/stop.txt', '');
      }
      expect(await cached).toBe(0);
      expect((await readOwnerFile(page, '/scratch/node_modules/.vite/deps')).text).toBe('cached');
      const { exit, out } = await server;
      expect(out).toBe(install ? '' : 'installed 3600000\n');
      expect(exit).toBe(0);
      expect((await readOwnerFile(page, '/scratch/node_modules/ms/package.json')).ok).toBe(true);
    } finally {
      letGo();
      await closeOwner(page);
    }
  });

test('npm stopped twice while it downloads: a write that waited for it ends', async ({ page }) => {
  const { downloading } = await holdMs(page, new Promise<void>(() => {}));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'beside-stopped',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
  });
  try {
    for (const [name, text] of Object.entries(FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const stopped = execLine(page, 'node stopped.cjs');
    await downloading;
    const { exit, out } = await stopped;
    expect(out.trim().split('\n').sort()).toEqual(['it waits', 'npm stopped', 'waited: cached']);
    expect(exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

test('a write that waits for the tree npm writes does not stop the other programs', async ({
  page,
}) => {
  await publishMany(page);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'beside-placing',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
  });
  try {
    for (const [name, text] of Object.entries(PLACING))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const { exit, out } = await execLine(page, 'node app.cjs');
    expect(out).toBe('the others went on\n');
    expect(exit).toBe(0);
    expect((await readOwnerFile(page, '/scratch/node_modules/cache.json')).text).toBe('{}');
    expect((await readOwnerFile(page, '/scratch/node_modules/many/f11999.js')).ok).toBe(true);
    // The package's script did not wait for the install it is part of.
    expect((await readOwnerFile(page, '/scratch/node_modules/from-script.txt')).text).toBe(
      'from a script',
    );
  } finally {
    await closeOwner(page);
  }
});
