/**
 * `net` servers on a path between processes, in the Workbench terminal. `processes.txt` is the
 * output of Node 24.16.0 on the same program.
 */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  readOwnerFile,
} from './fixtures.ts';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/path-sockets/${name}`, import.meta.url), 'utf8');

/** `leave.mjs after` on Node, its server killed or exited. */
const AFTER = 'after true ECONNREFUSED\nlisten EADDRINUSE\nlistens\n';

const boot = async (
  page: Page,
  id: string,
  files: Record<string, string>,
  persistence: 'ephemeral' | 'required' = 'ephemeral',
): Promise<void> => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `bu-path-sockets-${id}`,
    persistence,
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'path-sockets',
      templateId: 'browser-unit:path-sockets',
      files: { '/package.json': '{"name":"path-sockets","private":true}', ...files },
      firstMaterialization: { kind: 'install' },
      entryPath: Object.keys(files)[0] as string,
    },
  });
};

test('processes meet at a path as in Node: bytes, errors, kills, a slow reader', async ({
  page,
}) => {
  await boot(page, 'processes', { '/processes.mjs': fixture('processes.mjs') });
  try {
    const run = await execLine(page, 'node processes.mjs | cat');
    expect(run.out).toBe(fixture('processes.txt'));
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

test('a page reloaded over a server leaves its entry in the saved project: refused, then taken', async ({
  page,
}) => {
  const files = { '/leave.mjs': fixture('leave.mjs') };
  await boot(page, 'reload', files, 'required');
  // Its process goes with the page.
  void execLine(page, 'node leave.mjs stay').catch(() => {});
  await expect.poll(async () => (await readOwnerFile(page, '/scratch/up')).text).toBe('up');
  await flushOwnerDurable(page);
  await page.reload();
  await boot(page, 'reload', files, 'required');
  try {
    expect(await execLine(page, 'node leave.mjs after | cat')).toMatchObject({
      exit: 0,
      out: AFTER,
    });
  } finally {
    await closeOwner(page);
  }
});

test('two sandboxes of one page use one path, each program meets its own server, and leaves none behind; no-COI toolchain', async ({
  page,
}) => {
  await gotoHarness(page);
  const outputs = await page.evaluate(
    async ({ root, meet, leave }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const run = async (name: string): Promise<string> => {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await sandbox.fs.mkdir('/project', { recursive: true });
          await sandbox.fs.writeFile('/project/meet.mjs', meet);
          await sandbox.fs.writeFile('/project/leave.mjs', leave);
          const project = sandbox.project({ root: '/project' });
          const done = await project.run(
            `node meet.mjs ${name} && node leave.mjs exit && node leave.mjs after`,
          ).completion;
          return `${done.exitCode} ${done.stdout}${done.stderr}`;
        } finally {
          sandbox.dispose();
        }
      };
      return Promise.all([run('left'), run('right')]);
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      meet: fixture('meet.mjs'),
      leave: fixture('leave.mjs'),
    },
  );
  expect(outputs).toEqual(['left', 'right'].map((name) => `0 20 ${name}\nleaves true\n${AFTER}`));
});

/** The browser takes a peer's request for a realm's lock before the realm's own, once per realm. */
const peerFirst = async (page: Page): Promise<() => number> => {
  let served = 0;
  await page.context().route(/\/cross-realm\/realm-life\.ts/, async (route) => {
    const response = await route.fetch();
    served++;
    const overtaken = `{
      const { request } = LockManager.prototype;
      const asked = new Set();
      LockManager.prototype.request = function (name, ...rest) {
        // A peer's comes with a signal. Nobody holds the other name.
        const first = rest[0]?.signal !== undefined && !asked.has(name);
        if (first) asked.add(name);
        return request.call(this, first ? name + ':free' : name, ...rest);
      };
    }`;
    await route.fulfill({ response, body: `${overtaken}\n${await response.text()}` });
  });
  return () => served;
};

test('a server that has just bound is not taken for dead, though a client overtook its lock', async ({
  page,
}) => {
  const served = await peerFirst(page);
  await boot(page, 'busy', { '/busy.mjs': fixture('busy.mjs') });
  try {
    expect(await execLine(page, 'node busy.mjs | cat')).toMatchObject({
      out: 'answered\n',
      exit: 0,
    });
    expect(served()).toBeGreaterThan(0);
  } finally {
    await closeOwner(page);
  }
});

/** What `node <name>` prints without isolation, and its exit code. */
const runNoCoi = async (page: Page, name: string): Promise<string> => {
  await gotoHarness(page);
  return page.evaluate(
    async ({ root, name, program }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/project', { recursive: true });
        await sandbox.fs.writeFile(`/project/${name}`, program);
        const project = sandbox.project({ root: '/project' });
        const done = await project.run(`TMPDIR=/project node ${name}`).completion;
        return `${done.stdout}${done.stderr}${done.exitCode}`;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), name, program: fixture(name) },
  );
};

test('without isolation processes meet and end as in Node too; no-COI toolchain', async ({
  page,
}) => {
  expect(await runNoCoi(page, 'processes.mjs')).toBe(`${fixture('processes.txt')}0`);
});

test("each event is a turn of its own: ticks and promise jobs between, in Node's order", async ({
  page,
}) => {
  await boot(page, 'turns', { '/turns.mjs': fixture('turns.mjs') });
  try {
    const run = await execLine(page, 'node turns.mjs | cat');
    expect(run).toMatchObject({ out: fixture('turns.txt'), exit: 0 });
  } finally {
    await closeOwner(page);
  }
});

test('each event is a turn without isolation too; no-COI toolchain', async ({ page }) => {
  expect(await runNoCoi(page, 'turns.mjs')).toBe(`${fixture('turns.txt')}0`);
});

test('a server that has just bound is not taken for dead without isolation; no-COI toolchain', async ({
  page,
}) => {
  const served = await peerFirst(page);
  expect(await runNoCoi(page, 'busy.mjs')).toBe('answered\n0');
  expect(served()).toBeGreaterThan(0);
});
