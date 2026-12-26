import { setTimeout as sleep } from 'node:timers/promises';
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

/** Until `came`; `run` over before that fails with how it ended. No limit but the test's own: how long
 * a process takes to start or end is the machine's. */
async function until(
  came: () => boolean | Promise<boolean>,
  run: Promise<unknown> = new Promise(() => {}),
): Promise<void> {
  let over = false;
  const ended = run
    .finally(() => {
      over = true;
    })
    .then((how) => {
      throw new Error(`It ended before that: ${JSON.stringify(how)}`);
    });
  const look = async () => {
    while (!over && !(await came())) await sleep(50);
  };
  await Promise.race([ended, look()]);
}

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
      // `closeOwner` kills it after a red: that rejection would be reported in the red's place.
      server.catch(() => {});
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
        await until(async () => (await rounds()) > 0, server);
        install = beside('npm install');
      }
      await downloading;
      const cached = beside('node cache.cjs deps');
      await until(async () => (await readOwnerFile(page, '/scratch/began.txt')).ok, cached);
      const before = await rounds();
      await until(async () => (await rounds()) > before + 25, server);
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

for (const [how, cancel] of [
  ['execSync', 'stop'],
  ['spawnSync', 'close'],
  ['shell', 'stop'],
  ['shell', 'close'],
] as const)
  test(`a process started while npm downloads (${how}) ends with its run: ${cancel}`, async ({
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
      workspaceId: 'beside-started',
      template: 'hidden-empty',
      registryOrigin: new URL(registryUpstream({})).origin,
    });
    try {
      for (const [name, text] of Object.entries(FILES))
        await writeOwnerFile(page, `/scratch/${name}`, text);
      const session = await page.evaluateHandle(async (url) => {
        const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
        const project = fixture.currentProject();
        const install = project.terminals.open().run('npm install');
        return { project, install, terminal: project.terminals.open() };
      }, sealedWorkbenchFixtureUrl);
      await downloading;
      const before = page.workers().length;
      const line = how === 'shell' ? 'node stays.cjs' : `node starts.cjs ${how}`;
      const run = await session.evaluateHandle(({ terminal }, line) => terminal.run(line), line);
      // It runs, and the install still downloads.
      await until(
        async () => (await readOwnerFile(page, '/scratch/stays.txt')).ok,
        run.evaluate((run) => run.exited),
      );
      expect(page.workers()).toHaveLength(before + (how === 'shell' ? 1 : 2));
      if (cancel === 'stop') {
        expect(await run.evaluate((run) => run.stop())).toEqual({ code: null, signal: 'SIGTERM' });
        await until(() => page.workers().length === before);
        letGo();
        expect((await session.evaluate(({ install }) => install.exited)).code).toBe(0);
      } else {
        const closing = session.evaluate(({ project }) => project.close());
        await until(() => page.workers().length === before);
        letGo();
        await closing;
      }
      expect(page.workers()).toHaveLength(before);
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
    await writeOwnerFile(page, '/scratch/downloading.txt', '');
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
