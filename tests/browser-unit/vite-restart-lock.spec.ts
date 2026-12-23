/**
 * Vite 8.4.1 keeps `node_modules/.vite/lock` and asks `process.kill(pid, 0)` whether its owner
 * lives. A stopped run leaves the lock behind; the next run must start, also after a reload and
 * while other processes are alive.
 */
import { type Page, expect, test } from '@playwright/test';
import {
  type BootOwnerOptions,
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

/** `project.run()` until the dev server answers, then the user's stop. */
function startAndStop(page: Page): Promise<{ readonly status: number; readonly output: string }> {
  return page.evaluate(async (fixtureUrl) => {
    const fixture = await import(/* @vite-ignore */ fixtureUrl);
    const run = fixture.currentProject().run();
    let output = '';
    const detach = run.terminal.attach((chunk: string) => {
      output += chunk;
    });
    try {
      const preview = await Promise.race([
        run.ready,
        run.exited.then((exit: unknown) => {
          throw new Error(`dev server ended: ${JSON.stringify(exit)}\n${output}`);
        }),
      ]);
      const response = await fetch(preview.url, { cache: 'no-store' });
      await response.text();
      return { status: response.status, output };
    } finally {
      detach();
      await run.close();
    }
  }, sealedWorkbenchFixtureUrl);
}

const PIDS_JS =
  "const fs=require('fs'),d='node_modules/.vite/lock';console.log('LOCKS='+JSON.stringify(fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(d+'/'+f)).pid))+';')";

/** Pids of the locks on disk and of the live processes, as a guest reads them. */
async function pids(page: Page): Promise<{ readonly locks: number[]; readonly live: number[] }> {
  const { exit, out } = await execLine(page, `node -e "${PIDS_JS}" && ps`);
  expect(exit, out).toBe(0);
  return {
    locks: JSON.parse(/LOCKS=(\[.*?\]);/.exec(out)?.[1] ?? 'null'),
    live: [...out.matchAll(/^\s*(\d+) \?/gm)].map(([, pid]) => Number(pid)),
  };
}

/** Terminals that each hold one live Node process. */
function startIdleProcesses(page: Page, count: number): Promise<void> {
  return page.evaluate(
    async ({ fixtureUrl, terminals }) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      await Promise.all(
        Array.from({ length: terminals }, () => {
          const terminal = fixture.currentProject().terminals.open();
          return new Promise<void>((resolve) => {
            let output = '';
            terminal.attach((chunk: string) => {
              output += chunk;
              if (/idle=\d+;/.test(output)) resolve();
            });
            terminal.run(
              `node -e "setInterval(() => {}, 1000); console.log('idle=' + process.pid + ';')"`,
            );
          });
        }),
      );
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, terminals: count },
  );
}

test('the vite8 starter as shipped starts again after a stop, and after a reload beside other processes', async ({
  page,
}) => {
  const project: BootOwnerOptions = {
    workspaceId: 'bu-vite8-starter-restart',
    persistence: 'required',
    template: 'vite8',
  };
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, project);

  await test.step('start, stop, start in one session', async () => {
    expect((await startAndStop(page)).status).toBe(200);
    expect((await startAndStop(page)).status).toBe(200);
  });
  const stored = (await pids(page)).locks;
  expect(stored, 'the stop leaves the lock: the rows below need a stale one').toHaveLength(1);
  await flushOwnerDurable(page);
  await closeOwner(page);

  await page.reload();
  await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
  await bootOwner(page, project);

  await test.step('after a reload, with other processes alive', async () => {
    // More processes than the first session started: a table counting from 2 again would give
    // one of them the lock's pid.
    await startIdleProcesses(page, 6);
    const { locks, live } = await pids(page);
    expect(locks).toEqual(stored);
    expect(live.length).toBeGreaterThanOrEqual(6);
    expect(live).not.toContain(stored[0]);
    expect((await startAndStop(page)).status).toBe(200);
  });
  await closeOwner(page);
});
