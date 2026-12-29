import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { PROJECTS, onNode, quiet, said } from './fixtures/npm-workspaces.ts';

// The scripts of a monorepo as npm 11 runs them. no-COI twin: tests/no-coi/npm-workspaces.spec.ts.
for (const [name, project] of Object.entries(PROJECTS))
  test(`${name}: npm run at the root, of its members and in one`, async ({ page }) => {
    test.setTimeout(120_000);
    const node = onNode(project);
    await gotoHarness(page);
    await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    await bootOwner(page, {
      workspaceId: `bu-npm-workspaces-${name}`,
      template: 'hidden-empty',
      publicProjectRoot: '/scratch',
      registryOrigin: new URL(registryUpstream({})).origin,
      persistence: 'ephemeral',
      npmImageUrl: '/npm.bin',
      npmImageMode: 'fallback',
    });
    try {
      for (const [path, text] of Object.entries(project.files))
        await writeOwnerFile(page, `/scratch/${path}`, text);
      for (const [index, line] of project.lines.entries()) {
        const { out } = await execLine(page, `${quiet(line)}; cat /tmp/said`);
        expect.soft(said(out.replaceAll('\r\n', '\n'), '/scratch'), line).toEqual(node[index]);
      }
    } finally {
      await closeOwner(page);
    }
  });
