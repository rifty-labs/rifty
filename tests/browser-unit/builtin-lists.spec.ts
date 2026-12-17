import { expect, test } from '@playwright/test';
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
