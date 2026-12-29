/**
 * `next build` without cross-origin isolation. Next reads `process.memoryUsage()` and `v8.getHeapStatistics()` in the
 * trace of each of its phases: `NaN` here (ADR-0639).
 */
import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const manifest = new URL('../registry-locks/bu-next-image/package.json', import.meta.url);

test('no-COI: next build ends, and has rendered the page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Next reads heap_size_limit, which only Chromium tells');
  test.setTimeout(300_000);
  const files = {
    'package.json': readFileSync(manifest, 'utf8'),
    ...registryLockFile('package-lock.json', 'bu-next-image'),
    'app/layout.js':
      'export default ({ children }) => <html lang="en"><body>{children}</body></html>;\n',
    'app/page.js': 'export default () => <h1>built {String(1 + 1)}</h1>;\n',
  };
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const install = await project.run('npm install').completion;
        const build = await project.run(
          'NEXT_TEST_WASM_DIR=node_modules/@next/swc-wasm-nodejs npx next build --webpack',
        ).completion;
        const html = await project.fs
          .readFile('.next/server/app/index.html', 'utf8')
          .catch((error: Error) => error.message);
        return { install, build, html, coi: crossOriginIsolated };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files },
  );
  expect(seen.coi).toBe(false);
  expect(seen.install.exitCode, seen.install.stderr).toBe(0);
  const out = seen.build.stdout + seen.build.stderr;
  expect(seen.build.exitCode, out).toBe(0);
  expect(out).not.toContain('Not implemented');
  expect(seen.html.replaceAll('<!-- -->', '')).toContain('<h1>built 2</h1>');
});
