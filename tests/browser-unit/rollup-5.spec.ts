import { test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { files, rollup5Table, serveRollup5 } from './fixtures/rollup-5.ts';

const npms = {
  'rifty npm': {},
  'original npm': {
    npmImageUrl: '/assets/npm.bin',
    registryOrigin: new URL(registryUpstream({})).origin,
  },
};

for (const [npm, options] of Object.entries(npms))
  test(`npm install rollup, no version (${npm}): rollup 5 builds as in Node, by API and by CLI`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await serveRollup5(page.context());
    await page
      .context()
      .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    await gotoHarness(page);
    await bootOwner(page, { workspaceId: 'rollup-5', template: 'hidden-empty', ...options });
    try {
      for (const [path, text] of Object.entries(files))
        await writeOwnerFile(page, `/scratch/${path}`, text);
      await rollup5Table(async (line) => {
        const { exit, out } = await execLine(page, line);
        if (exit !== 0) throw new Error(`${line}: exit ${exit}\n${out}`);
        return out;
      });
    } finally {
      await closeOwner(page);
    }
  });
