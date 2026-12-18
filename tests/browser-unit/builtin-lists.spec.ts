import { type Page, expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const print =
  "process.stdout.write(JSON.stringify(require('node:module').builtinModules) + '\\n');";

/**
 * Each realm a program runs in is its own worker with its own entry, so its own list of builtins:
 * a child is not missing a module its parent has.
 */
test('every Node realm of a project carries the same builtins', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'builtin-lists',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/list.cjs', print);
    await writeOwnerFile(
      page,
      '/scratch/realms.cjs',
      `${print}
const { execSync, fork, spawn } = require('node:child_process');
process.stdout.write(execSync('node list.cjs'));
const next = (start) => new Promise((done) => start().on('exit', done));
next(() => spawn('node', ['list.cjs'], { stdio: 'inherit' }))
  .then(() => next(() => fork('./list.cjs')))
  .then(() => next(() => new (require('node:worker_threads').Worker)('./list.cjs')));`,
    );
    const { exit, out } = await execLine(page, 'node realms.cjs');
    expect(exit, out).toBe(0);
    const lists = out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(lists).toHaveLength(5);
    for (const list of lists) expect(list).toEqual(lists[0]);
    for (const name of ['child_process', 'worker_threads', 'vm', 'wasi', 'net', 'http', 'https'])
      expect(lists[0]).toContain(name);
    expect(lists[0]?.at(-1)).toBe('sqlite');
  } finally {
    await closeOwner(page);
  }
});

const workspacePath = process.cwd().replaceAll('\\', '/');
const noCoiRealms = `${print}
const { exec, fork, spawn } = require('node:child_process');
const next = (start) => new Promise((done) => start().on('exit', done));
exec('node list.cjs', (error, out) => {
  if (error) throw new Error(error.message + ' ' + error.stderr);
  process.stdout.write(out);
  next(() => spawn('node', ['list.cjs'], { stdio: 'inherit' })).then(() => next(() => fork('./list.cjs')));
});`;

/** Every realm of the no-COI toolchain (program, exec, spawn, fork): Workers stay COI-only. */
async function noCoiLists(page: Page): Promise<{ coi: boolean; lists: string[][] }> {
  return await page.evaluate(
    async ({ root, list, realms }) => {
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
        await sandbox.fs.mkdir('/lists', { recursive: true });
        await sandbox.fs.writeFile('/lists/list.cjs', list);
        await sandbox.fs.writeFile('/lists/realms.cjs', realms);
        const done = await sandbox.project({ root: '/lists' }).run('node realms.cjs').completion;
        if (done.exitCode !== 0)
          throw new Error(`${done.status} ${done.exitCode} ${done.error?.message} ${done.stderr}`);
        const lists = done.stdout
          .trim()
          .split('\n')
          .map((line: string) => JSON.parse(line) as string[]);
        return { coi: crossOriginIsolated, lists };
      } finally {
        sandbox.dispose();
      }
    },
    { root: workspacePath, list: print, realms: noCoiRealms },
  );
}

/**
 * Its lists name the same groups in the same order, so a no-COI program sees the COI order
 * without `sqlite`, which no-COI does not carry. A program can read the order:
 * `module.builtinModules`.
 */
test('the no-COI toolchain carries the builtins of a COI project in the same order', async ({
  page,
  context,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'builtin-lists-order',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  let coiList: string[];
  try {
    await writeOwnerFile(page, '/scratch/list.cjs', print);
    const { exit, out } = await execLine(page, 'node list.cjs');
    expect(exit, out).toBe(0);
    coiList = JSON.parse(out.trim()) as string[];
  } finally {
    await closeOwner(page);
  }
  expect(coiList.at(-1)).toBe('sqlite');
  const expected = coiList.slice(0, -1);

  const onCoiHost = await noCoiLists(page);
  expect(onCoiHost.coi).toBe(true);

  const headerless = await context.newPage();
  await headerless.route(/\/unit-harness\.html\?no-coi=1$/, async (route) => {
    const upstream = await route.fetch();
    const headers = Object.fromEntries(
      Object.entries(upstream.headers()).filter(
        ([name]) =>
          name !== 'cross-origin-opener-policy' && name !== 'cross-origin-embedder-policy',
      ),
    );
    await route.fulfill({ response: upstream, headers });
  });
  await headerless.goto('/unit-harness.html?no-coi=1');
  const onNoCoiHost = await noCoiLists(headerless);
  expect(onNoCoiHost.coi).toBe(false);

  for (const { lists } of [onCoiHost, onNoCoiHost]) {
    expect(lists).toHaveLength(4);
    for (const list of lists) expect(list).toEqual(expected);
  }
});
