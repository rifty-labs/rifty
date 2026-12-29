/** pnpm 12 on a page without isolation: refused by what it needs, however it is started. */
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { routeLock } from '../browser-unit/fixtures/locked-registry.ts';
import { expect, test } from './fixtures/test.ts';

test('pnpm 12 says that the page is not isolated', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  await routeLock(page, 'tests/registry-locks/bu-pnpm-12');
  await page.goto('/no-coi-harness.html');
  const results = await page.evaluate(
    async ({ root, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'pnpm-12', persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const p = s.project({ root: '/app' });
        await p.fs.writeFile('package.json', '{"name":"app","private":true}');
        await p.fs.writeFile(
          'child.cjs',
          "process.exitCode = require('node:child_process').spawnSync('npx', ['pnpm', '--version'], { stdio: 'inherit' }).status;",
        );
        const results = [];
        for (const line of [
          'npm install --ignore-scripts pnpm@12.31.0',
          'npx pnpm --version',
          'node child.cjs',
        ]) {
          const { status, exitCode, stdout, stderr, error } = await p.run(line).completion;
          results.push({ status, exitCode, stdout, told: `${stderr}${error?.message ?? ''}` });
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), origin: new URL(registryUpstream({})).origin },
  );
  const [installed, typed, child] = results;
  expect(installed, JSON.stringify(installed)).toMatchObject({ exitCode: 0 });
  for (const run of [typed!, child!]) {
    expect(run.exitCode, JSON.stringify(run)).not.toBe(0);
    expect(run.stdout).toBe('');
    expect(run.told).toContain(
      'Not implemented: pnpm@12.31.0 (pnpm 12 is a native program; its WebAssembly build shares memory with its threads, and the page is not cross-origin isolated)',
    );
  }
});
