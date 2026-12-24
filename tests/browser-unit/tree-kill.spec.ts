import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, execLine, execLineUntil, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { stoppedRows, treeKillFiles, treeKillRows } from './fixtures/tree-kill-programs.ts';

test('concurrently -k and tree-kill: each SIGTERM listener of the tree runs to its end', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-tree-kill',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  const idle = page.workers().length;
  const files = { ...treeKillFiles, ...registryLockFile('package-lock.json', 'bu-concurrently') };
  for (const [path, text] of Object.entries(files))
    await writeOwnerFile(page, `/scratch/${path}`, text);
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
  for (const [line, out] of treeKillRows) {
    await execLine(page, 'rm -f ready');
    const run = await execLine(page, line);
    expect.soft({ exit: run.exit, out: stripVTControlCharacters(run.out) }, line).toEqual({
      exit: 0,
      out,
    });
  }
  const listed = async () => (await execLine(page, 'ps -A -o pid --no-headers')).out;
  const alone = (line: string) =>
    expect.poll(() => page.workers().length, { message: line }).toBe(idle);
  await alone('the lines above');
  const before = await listed();
  for (const [line, marker] of stoppedRows) {
    await execLineUntil(page, line, marker);
    await alone(line);
    expect.soft(await listed(), line).toBe(before);
  }
});
