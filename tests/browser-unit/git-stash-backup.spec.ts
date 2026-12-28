import { type Page, expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, flushOwnerDurable, gotoHarness } from './fixtures.ts';

test('closing the tab after reset leaves the edits or a readable two-tree backup', async ({
  page,
  context,
}) => {
  const options = {
    workspaceId: 'bu-stash-backup',
    template: 'hidden-empty',
    persistence: 'required',
  } as const;
  const open = async (tab: Page) => {
    await gotoHarness(tab);
    await bootOwner(tab, options);
    return async (line: string) => {
      const { exit, out } = await execLine(tab, line);
      expect(exit, `${line} ${out}`).toBe(0);
      return out.trim();
    };
  };
  const run = await open(page);
  await run('git init && echo base > a && git add a && git commit -m base');
  await run('echo staged > a && git add a && echo working > a');
  await flushOwnerDurable(page);
  const oid = await run('git stash create');
  expect(oid).toMatch(/^[0-9a-f]{40}$/);
  await run(`git stash store --quiet --message backup ${oid}`);
  const reset = await execLine(page, 'git reset --hard HEAD');
  await page.close();
  expect(reset.exit, reset.out).toBe(0);
  const next = await context.newPage();
  const read = await open(next);
  try {
    if (await read('git stash list --format=%H')) {
      expect(await read('git stash list --format=%H')).toBe(oid);
      await read('git reset --hard HEAD');
      await read('git stash apply --quiet --index 0');
      await read('git stash drop --quiet 0');
    }
    expect(await read('git show :a')).toBe('staged');
    expect(await read('cat a')).toBe('working');
  } finally {
    await closeOwner(next);
    await next.close();
  }
});
