import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { LOAD, NATIVE, files, install } from './fixtures/npm-linux-os.ts';

test('the original npm installs a package that knows Linux, and refuses a native one', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'bu-npm-linux-os',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    for (const [name, text] of Object.entries(files()))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const installed = await execLine(page, install());
    expect(installed.exit, installed.out).toBe(0);
    expect(await execLine(page, LOAD)).toEqual({ exit: 0, out: 'function rifty\n' });
    expect((await execLine(page, 'npx dotenvx --version')).out).toContain('1.75.1');
    const native = await execLine(page, 'npm ci --prefix native');
    expect(native.exit, native.out).toBe(1);
    expect(stripVTControlCharacters(native.out)).toMatch(NATIVE);
  } finally {
    await closeOwner(page);
  }
});
