import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { LINES, monorepo, opened } from '../browser-unit/fixtures/npm-workspaces-vite.ts';
import { expect, test } from './fixtures/test.ts';

// COI twin: tests/browser-unit/npm-workspaces-vite.spec.ts.
test('a monorepo installs from its lock, builds, and its app opens', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium npm image transport');
  test.setTimeout(180_000);
  const files = monorepo('nocoi-vite-7.3.6-dev');
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  const session = await page.evaluateHandle(
    async ({ root, files, opened, registryOrigin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
          registryOrigin,
          npmImageUrl: '/npm.bin',
          npmImageMode: 'fallback',
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
      // The install nobody typed.
      const other = sandbox.project({ root: '/opened' });
      for (const [path, text] of Object.entries(opened)) await other.fs.writeFile(path, text);
      await sandbox.toolchain.install({ cwd: '/opened', registryUrl: '/npm-registry' });
      const linked = await other.fs.readFile('node_modules/@mono/core/src.js', 'utf8');
      return { sandbox, project, linked };
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      files,
      opened: opened(files),
      registryOrigin: new URL(registryUpstream({})).origin,
    },
  );
  try {
    expect(await session.evaluate(({ linked }) => linked)).toContain('answer');
    for (const line of LINES) {
      const { exitCode, stdout, stderr, error } = await session.evaluate(
        async ({ project }, line) => {
          const { exitCode, stdout, stderr, error } = await project.run(line).completion;
          return { exitCode, stdout, stderr, error: error?.message };
        },
        line,
      );
      expect(exitCode, `${line}\n${error}\n${stdout}${stderr}`).toBe(0);
    }
    await session.evaluate(async ({ sandbox, project }) => {
      const ready = new Promise<string>((resolve) =>
        sandbox.runtime.on(
          (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
            const live = event.type === 'ports' && event.ports?.find(({ port }) => port === 5174);
            if (live) resolve(live.previewUrl);
          },
        ),
      );
      const run = project.run('npm run dev -w apps/web');
      const ended = run.completion.then((result: object) => {
        throw Error(JSON.stringify(result));
      });
      const frame = document.createElement('iframe');
      frame.src = await Promise.race([ready, ended]);
      document.body.append(frame);
    });
    await expect(page.frameLocator('iframe').locator('#app')).toHaveText('built 42', {
      timeout: 30_000,
    });
  } finally {
    await session.evaluate(({ sandbox }) => sandbox.dispose());
  }
});
