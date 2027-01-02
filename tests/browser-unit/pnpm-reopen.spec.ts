/**
 * `pnpm install` over the tree rifty installed, package.json as it was: the install record stays (the
 * tree is whole), so the next open leaves pnpm's tree and the user's edit in it, and the next `pnpm
 * install` and rifty's `npm install` go on over it as on Node. With an edited package.json the open
 * installs again: `docs/backlog/npm-client/refused-call-at-tree-drops-record.md`.
 */
import { expect, test } from '@playwright/test';
import { REOPEN, asNode, editLoads, pnpmReopened } from './fixtures/pnpm-reopen.ts';

test('a tree pnpm made outlives a new session, and both installers go on over it as on Node', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { rifty, node } = await pnpmReopened(page, 'pnpm-reopen', [
    'pnpm install',
    'edit a package',
    REOPEN,
    'pnpm install',
    'npm install',
  ]);
  for (const [i, row] of rifty.entries()) {
    expect(asNode(row.state), `${i}: ${row.step}`).toEqual(asNode(node[i]!.state));
    expect(row.code, row.output).toEqual(node[i]!.code);
  }
  const [, , , reopened] = rifty;
  expect(reopened!.health).toEqual({ disposition: 'healthy', issues: [] });
  expect(reopened!.state.tree['node_modules/top']).toMatch(/^-> \.pnpm\//);
  expect(editLoads(reopened!.state)).toBe(true);
  expect(rifty.map(({ state }) => state.record)).toEqual(rifty.map(() => 'trusted'));
});
