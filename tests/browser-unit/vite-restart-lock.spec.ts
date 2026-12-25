/**
 * Vite 8.4.1 keeps `node_modules/.vite/lock` and asks `process.kill(pid, 0)` whether its owner
 * lives. Ctrl-C and a stop let Vite remove it, as Node 24.16.0 (SIGINT, SIGTERM); a killed one
 * leaves it, and the next run must start, also after a reload and while other processes are alive.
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

type Exit = { readonly code: number | null; readonly signal: string | null };

/** `project.run()` until the dev server answers, then its end. */
function startAndEnd(
  page: Page,
  end: 'Ctrl-C' | 'stop' | 'kill -9',
): Promise<{ readonly status: number; readonly exit: Exit }> {
  return page.evaluate(
    async ({ fixtureUrl, end, kill }) => {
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
        if (end === 'Ctrl-C') run.signal('SIGINT');
        else if (end === 'stop') void run.stop();
        else await fixture.executeProjectLine(kill);
        return { status: response.status, exit: await run.exited };
      } finally {
        detach();
        await run.close();
      }
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, end, kill: `node -e "${KILL_JS}"` },
  );
}

const KILL_JS =
  "const fs=require('fs'),d='node_modules/.vite/lock';for(const f of fs.readdirSync(d))process.kill(JSON.parse(fs.readFileSync(d+'/'+f)).pid,'SIGKILL')";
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

test('the vite8 starter as shipped starts again after any end, and after a reload beside other processes', async ({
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

  await test.step('start and end in one session', async () => {
    // The line is `vite`, no sh: its end is the program's own, as Node's `'exit'` tells it. Vite
    // catches SIGTERM and exits 143.
    for (const [end, exit, locks] of [
      ['Ctrl-C', { code: null, signal: 'SIGINT' }, 0],
      ['stop', { code: 143, signal: null }, 0],
      ['kill -9', { code: null, signal: 'SIGKILL' }, 1],
      ['kill -9', { code: null, signal: 'SIGKILL' }, 1],
    ] as const) {
      expect(await startAndEnd(page, end), end).toEqual({ status: 200, exit });
      expect((await pids(page)).locks, end).toHaveLength(locks);
    }
  });
  const stored = (await pids(page)).locks;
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
    expect((await startAndEnd(page, 'stop')).status).toBe(200);
  });
  await closeOwner(page);
});
