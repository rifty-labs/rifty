import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { LOAD, NATIVE, files, install } from '../browser-unit/fixtures/npm-linux-os.ts';
import { expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

test('no-COI: the original npm installs a package that knows Linux, and refuses a native one', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  const { coi, ends } = await page.evaluate(
    async ({ root, origin, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl: '/npm.bin',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const ends: { exitCode: number | null; out: string }[] = [];
        for (const line of lines) {
          const end = await project.run(line).completion;
          ends.push({ exitCode: end.exitCode, out: end.stdout + end.stderr });
        }
        return { coi: crossOriginIsolated, ends };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      origin: new URL(registryUpstream({})).origin,
      files: files(),
      lines: [install(), LOAD, 'npx dotenvx --version', 'npm ci --prefix native'],
    },
  );
  expect(coi).toBe(false);
  const [installed, loaded, version, native] = ends;
  expect(installed?.exitCode, installed?.out).toBe(0);
  expect(loaded).toEqual({ exitCode: 0, out: 'function rifty\n' });
  expect(version?.out).toContain('1.75.1');
  expect(native?.exitCode, native?.out).toBe(1);
  expect(native?.out).toMatch(NATIVE);
});
