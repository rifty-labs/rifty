import { readFileSync, writeFileSync } from 'node:fs';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import {
  checkViteOutput,
  files,
  origin,
  outputs,
  viteRegistry,
} from '../browser-unit/fixtures/npm-express/vite.ts';
import { expect, test } from './fixtures/test.ts';

for (const missing of [false, true]) {
  const title = missing
    ? 'original npm names the missing esbuild twin and rejects installation'
    : 'original npm installs Vite 7, builds TypeScript and serves the app through the SDK';
  test(title, async ({ page, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    // Context routing disables the module cache on every post-npm Worker replacement.
    const image = testInfo.outputPath('npm.bin');
    writeFileSync(image, buildNpmImage());
    const bodies = viteRegistry(origin);
    if (missing) {
      const older = JSON.parse(
        readFileSync(
          'tests/integration/fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.json',
          'utf8',
        ),
      );
      bodies.set(
        '/esbuild-wasm',
        Buffer.from(
          JSON.stringify({
            name: older.name,
            versions: { [older.version]: older },
            'dist-tags': { latest: older.version },
          }),
        ),
      );
    }
    const hits: string[] = [];
    await withRegistry(
      (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Headers', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
          res.writeHead(204).end();
          return;
        }
        const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
        hits.push(path);
        const body = bodies.get(path);
        if (!body) return res.writeHead(404).end();
        res.setHeader(
          'Content-Type',
          path.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
        );
        res.end(body);
      },
      async (_dir, base) => {
        await page.goto('/no-coi-harness.html');
        const session = await page.evaluateHandle(
          async ({ root, origin, files, base, image }) => {
            const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
            const s = await createSandbox({
              requireCrossOriginIsolation: false,
              serviceWorkerUrl: '/sw.js',
              toolchain: {
                npmImageUrl: `/@fs${image}`,
                registryUrl: base,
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
          { root: process.cwd(), origin, files, base, image: image.replaceAll('\\', '/') },
        );
        try {
          if (missing) {
            const result = await session.evaluate(
              async ({ s, cwd }) =>
                s.project({ root: cwd }).run('npm install esbuild@0.28.2').completion,
            );
            expect(result.exitCode, result.stderr).toBe(1);
            expect(result.stderr).toContain('esbuild@0.28.2');
            expect(result.stderr).toContain('esbuild-wasm@0.28.2');
            expect(result.stderr).toContain('missing-twin');
            expect(hits.filter((p) => p.startsWith('/esbuild-wasm'))).toEqual(['/esbuild-wasm']);
            return;
          }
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
      },
    );
  });
}
