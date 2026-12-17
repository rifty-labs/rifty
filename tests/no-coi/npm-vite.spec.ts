import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  checkViteOutput,
  files,
  origin,
  outputs,
  serveViteRegistry,
} from '../browser-unit/fixtures/npm-express/vite.ts';
import { expect, test } from './fixtures/test.ts';

test('original npm installs Vite 7, builds TypeScript and serves the app through the SDK', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const image = buildNpmImage();
  await page.goto('/no-coi-harness.html');
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: image }));
  const hits = await serveViteRegistry(page);
  const session = await page.evaluateHandle(
    async ({ root, origin, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          npmImageUrl: '/npm.bin',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const cwd = '/app';
      for (const [name, text] of Object.entries(files))
        await s.fs.writeFile(`${cwd}/${name}`, text);
      const p = s.project({ root: cwd });
      return {
        s,
        cwd,
        run: async (line: string) => {
          const r = await p.run(line).completion;
          if (r.exitCode !== 0) throw Error(JSON.stringify(r));
          return r.stdout.trim();
        },
      };
    },
    { root: process.cwd(), origin, files },
  );
  try {
    await session.evaluate(({ run }) => run('npm install vite@7'));
    expect(hits).toContain('/esbuild-wasm/-/esbuild-wasm-0.28.2.tgz');
    expect(
      await session.evaluate(({ run }) => run('node node_modules/.bin/esbuild --version')),
    ).toBe('0.28.2');
    const built = await session.evaluate(async ({ s, cwd }, paths) => {
      const binPath = `${cwd}/node_modules/.bin/vite`;
      const build = await s.toolchain.runBin({ cwd, binPath, args: ['build'] });
      if (build.exitCode !== 0) throw Error(JSON.stringify(build));
      const result = Object.fromEntries(
        await Promise.all(
          Object.entries(paths).map(async ([key, path]) => [
            key,
            await s.fs.readFile(`${cwd}/${path}`, 'utf8'),
          ]),
        ),
      );
      const server = await s.toolchain.startBin({
        cwd,
        binPath,
        args: ['--host', '127.0.0.1', '--port', '5174', '--strictPort'],
        port: 5174,
      });
      const frame = document.createElement('iframe');
      frame.src = server.previewUrl;
      document.body.append(frame);
      return result;
    }, outputs);
    checkViteOutput(built, hits);
    await expect(page.frameLocator('iframe').locator('#app')).toHaveText('built 42', {
      timeout: 30000,
    });
  } finally {
    await session.evaluate(({ s }) => s.dispose());
  }
});
