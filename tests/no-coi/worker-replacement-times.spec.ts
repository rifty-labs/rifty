import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

// The original npm's `npx` ends its Worker; the next one gets the project from the recovery image.
// `make`, `tsc -b` and the caches of eslint and vitest compare times: a program leaves them alone.
test('files keep their times over a program that replaces the Worker', async ({ page }) => {
  const image = buildNpmImage();
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: image }));
  await page.goto('/no-coi-harness.html');
  const { npx, before, after } = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
      },
    });
    try {
      const files = {
        'package.json': '{"name":"app","private":true}',
        '.npmrc': 'update-notifier=false\n',
        'node_modules/hello/package.json': '{"name":"hello","version":"1.0.0","bin":"cli.js"}',
        'node_modules/hello/cli.js': '#!/usr/bin/env node\nconsole.log("hello");\n',
        'src/a.txt': 'a',
        'set.cjs': `const fs = require('fs');
          fs.mkdirSync('node_modules/.bin');
          fs.symlinkSync('../hello/cli.js', 'node_modules/.bin/hello');
          fs.chmodSync('node_modules/hello/cli.js', 0o755);
          fs.symlinkSync('src/a.txt', 'link');
          fs.utimesSync('src/a.txt', 1000, 2000);
          fs.lutimesSync('link', 3000, 4000);
          fs.utimesSync('src', 5000, 6000);
          fs.mkdirSync('lib');
          fs.utimesSync('lib', 7000, 8000);
          fs.utimesSync('node_modules', 9000, 10000);`,
        'times.cjs': `const fs = require('fs');
          console.log(JSON.stringify(['src/a.txt', 'link', 'src', 'node_modules', 'lib', 'lib/b.txt', 'set.cjs', 'package.json']
            .map((p) => [p, fs.lstatSync(p).atimeMs, fs.lstatSync(p).mtimeMs])));`,
      };
      const p = s.project({ root: '/app' });
      // The installer's stamp is put back last, into `node_modules`: npm distrusts its hidden lockfile
      // beside a newer one.
      await s.fs.writeFile('/app/package.json', files['package.json']);
      await s.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' });
      for (const [path, text] of Object.entries(files)) await s.fs.writeFile(`/app/${path}`, text);
      const run = (line: string) => p.run(line).completion;
      await run('node set.cjs');
      // Through the SDK: a new time for the file, or for the directory that gets one.
      await s.fs.writeFile('/app/src/a.txt', 'b');
      await s.fs.writeFile('/app/lib/b.txt', 'b');
      const before = await run('node times.cjs');
      const npx = await run('npx hello');
      const after = await run('node times.cjs');
      return { npx, before: before.stdout, after: after.stdout };
    } finally {
      s.dispose();
    }
  }, process.cwd());
  expect(npx, npx.stderr).toMatchObject({ exitCode: 0, stdout: 'hello\n' });
  expect(JSON.parse(before).slice(0, 4)).toEqual([
    ['src/a.txt', 1_000_000, expect.any(Number)],
    ['link', 3_000_000, 4_000_000],
    ['src', 5_000_000, 6_000_000],
    ['node_modules', 9_000_000, 10_000_000],
  ]);
  expect(after).toBe(before);
});
