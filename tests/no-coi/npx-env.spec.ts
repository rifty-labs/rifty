import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { npmRecordings } from '../browser-unit/fixtures/npm-express/scenario.ts';
import { lines, npxFiles, shim } from '../browser-unit/fixtures/npx-env.ts';
import { cases, files, measured, oracle } from '../browser-unit/fixtures/npx-oracle.ts';
import * as workspace from '../browser-unit/fixtures/npx-workspace.ts';
import { expect, test } from './fixtures/test.ts';

test('npx child cross-env', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium npm image transport');
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page
    .context()
    .route('**/npm-registry/npm', (route) =>
      route.fulfill({ body: npmRecordings().get('GET /npm'), contentType: 'application/json' }),
    );
  const result = await page.evaluate(
    async ({ root, files, shim, lines, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
          npmImageUrl: '/npm.bin',
          npmImageMode: 'fallback',
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await p.fs.writeFile(path, body);
        const i = await p.run('npm install').completion;
        if (i.exitCode !== 0) throw new Error(i.stderr + JSON.stringify(i.error));
        await p.fs.writeFile('node_modules/.bin/probe', shim);
        const results = [];
        for (const [line] of lines) {
          const r = await p.run(line).completion;
          results.push({ exit: r.exitCode, out: r.stdout + r.stderr });
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    {
      root: process.cwd(),
      files: npxFiles(),
      origin: new URL(registryUpstream({})).origin,
      shim,
      lines,
    },
  );
  for (const [index, { exit, out }] of result.entries()) {
    expect.soft(exit, out).toBe(0);
    expect.soft(out, lines[index][0]).toContain(lines[index][1]);
  }
});

test('installed npx environment matches npm 11', async ({ page }) => {
  const expected = oracle('/app');
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, cases }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await p.fs.writeFile(path, body);
        const results = [];
        for (const line of cases) {
          const r = await p.run(line).completion;
          results.push({ exit: r.exitCode, out: r.stdout + r.stderr });
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd(), files, cases },
  );
  for (const [index, { exit, out }] of result.entries())
    expect.soft(measured(exit, out), cases[index]).toEqual(expected[index]);
});

// The packages a setting chooses: npm's own exec, as for `-w`.
test('npx in the packages a setting chooses matches npm 11', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium npm image transport');
  const expected = workspace.oracle();
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  const result = await page.evaluate(
    async ({ root, files, cases, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
          npmImageUrl: '/npm.bin',
          npmImageMode: 'fallback',
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await p.fs.writeFile(path, body);
        const results = [];
        for (const line of cases) {
          const r = await p.run(line).completion;
          results.push({ exit: r.exitCode, out: r.stdout + r.stderr });
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    {
      root: process.cwd(),
      files: workspace.files,
      cases: workspace.cases,
      origin: new URL(registryUpstream({})).origin,
    },
  );
  for (const [index, { exit, out }] of result.entries())
    expect
      .soft(workspace.measured(exit, out, '/app'), workspace.cases[index])
      .toEqual(expected[index]);
});
