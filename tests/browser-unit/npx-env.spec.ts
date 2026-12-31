import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { npmRecordings } from './fixtures/npm-express/scenario.ts';
import { lines, npxFiles, shim } from './fixtures/npx-env.ts';
import { cases, files, measured, oracle } from './fixtures/npx-oracle.ts';
import * as workspace from './fixtures/npx-workspace.ts';

for (const pkg of ['cross-env', 'concurrently'])
  test(`npx child ${pkg}`, async ({ page }) => {
    await gotoHarness(page);
    await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    await page
      .context()
      .route('**/npm-registry/npm', (route) =>
        route.fulfill({ body: npmRecordings().get('GET /npm'), contentType: 'application/json' }),
      );
    await bootOwner(page, {
      workspaceId: `bu-npx-env-${pkg}`,
      template: 'hidden-empty',
      publicProjectRoot: '/scratch',
      registryOrigin: new URL(registryUpstream({})).origin,
      persistence: 'ephemeral',
      npmImageUrl: '/npm.bin',
      npmImageMode: 'fallback',
    });
    try {
      for (const [p, v] of Object.entries(npxFiles(pkg)))
        await writeOwnerFile(page, `/scratch/${p}`, v);
      const install = await execLine(page, 'npm install');
      expect(install.exit, install.out).toBe(0);
      await writeOwnerFile(page, '/scratch/node_modules/.bin/probe', shim);
      const commands =
        pkg === 'cross-env'
          ? lines
          : ([['npx concurrently "probe child"', "CHILD undefined 'concurrently'"]] as const);
      for (const [line, expected] of commands) {
        const { exit, out } = await execLine(page, line);
        expect.soft(exit, out).toBe(0);
        expect.soft(stripVTControlCharacters(out), line).toContain(expected);
      }
    } finally {
      await closeOwner(page);
    }
  });

test('installed npx environment matches npm 11', async ({ page }) => {
  const expected = oracle('/scratch');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-npx-probe',
    template: 'hidden-empty',
    publicProjectRoot: '/scratch',
    registryOrigin: new URL(registryUpstream({})).origin,
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    for (const [index, line] of cases.entries()) {
      const { exit, out } = await execLine(page, `cd /scratch && ${line}`);
      expect.soft(measured(exit, out), line).toEqual(expected[index]);
    }
  } finally {
    await closeOwner(page);
  }
});

// The packages a setting chooses: npm's own exec, as for `-w`.
test('npx in the packages a setting chooses matches npm 11', async ({ page }) => {
  const expected = workspace.oracle();
  await gotoHarness(page);
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'bu-npx-workspace',
    template: 'hidden-empty',
    publicProjectRoot: '/scratch',
    registryOrigin: new URL(registryUpstream({})).origin,
    persistence: 'ephemeral',
    npmImageUrl: '/npm.bin',
    npmImageMode: 'fallback',
  });
  try {
    for (const [path, body] of Object.entries(workspace.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    for (const [index, line] of workspace.cases.entries()) {
      const { exit, out } = await execLine(page, `cd /scratch && ${line}`);
      expect.soft(workspace.measured(exit, out, '/scratch'), line).toEqual(expected[index]);
    }
  } finally {
    await closeOwner(page);
  }
});
