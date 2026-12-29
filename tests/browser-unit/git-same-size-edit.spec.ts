import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

/** A lost one lets a hook pass and `jest -o` skip a test. The memory store has the same row under vitest. */
test('on OPFS git sees an edit of the same size right after git add', async ({ page }) => {
  await gotoHarness(page);
  const workspace = { workspaceId: 'git-same-size-edit', template: 'hidden-empty' } as const;
  await bootOwner(page, { ...workspace, persistence: 'required' });
  try {
    const made = await execLine(page, 'git init -q && printf one >f && git add f');
    expect(made.exit, made.out).toBe(0);
    const edits =
      'for n in 1 2 3 4 5 6 7 8; do printf one >f; git add f; printf two >f; git ls-files -m; git status --porcelain f; done';
    const { out } = await execLine(page, edits);
    expect(out.replaceAll('\r', '')).toBe('f\nAM f\n'.repeat(8));
  } finally {
    await closeOwner(page);
  }
});
