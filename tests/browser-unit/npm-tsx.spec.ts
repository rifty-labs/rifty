import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { origin, serveViteRegistry } from './fixtures/npm-express/vite.ts';

// Original npm installs esbuild, whose library redirects to a mounted twin. The built-in
// installer in import-tools installs esbuild-wasm in the project itself.
async function open(page: Page) {
  await gotoHarness(page);
  // The same esbuild 0.28.2, platform packages, fsevents and twin as Vite. tsx's tarball
  // comes from the lane's lock registry.
  await serveViteRegistry(page);
  const lock = JSON.parse(
    readFileSync(
      new URL('../registry-locks/bu-import-tools/package-lock.json', import.meta.url),
      'utf8',
    ),
  );
  const { resolved, integrity, ...entry } = lock.packages['node_modules/tsx'];
  const manifest = { name: 'tsx', ...entry, dist: { tarball: resolved, integrity } };
  const context = page.context();
  await context.route('**/npm-registry/tsx', (route) =>
    route.fulfill({
      json: {
        name: 'tsx',
        'dist-tags': { latest: entry.version },
        versions: { [entry.version]: manifest },
      },
    }),
  );
  await context.route('**/npm-registry/tsx/-/**', (route) => route.continue());
  await context.route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'npm-tsx',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: origin,
    npmImageUrl: '/assets/npm.bin',
  });
  await writeOwnerFile(page, '/scratch/package.json', '{"name":"app","private":true}');
  await writeOwnerFile(
    page,
    '/scratch/src/a.ts',
    'const n: number = 41; console.log("file=" + (n + 1))',
  );
}

const file = 'npx --yes tsx src/a.ts';
const evaluate = `npx --yes tsx -e 'const n: number = 7; console.log("eval=" + n)'`;

// esbuild's caller waits in Atomics.wait with no deadline if the thread cannot load its entry.
async function run(page: Page, line: string, expected: string) {
  const { exit, out } = await test.step(line, () => execLine(page, line), { timeout: 20_000 });
  expect(exit, out).toBe(0);
  expect(stripVTControlCharacters(out)).toContain(expected);
}

for (const [line, expected] of [
  [file, 'file=42'],
  [evaluate, 'eval=7'],
] as const) {
  test(`original npm without local tsx: ${line}`, async ({ page }) => {
    await open(page);
    try {
      await run(page, line, expected);
    } finally {
      await closeOwner(page);
    }
  });
}

test('original npm with local tsx: only redirect targets mount a twin at Worker entry', async ({
  page,
}) => {
  await open(page);
  try {
    const install = await execLine(page, 'npm install --no-audit --no-fund tsx');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(
      page,
      '/scratch/other.cjs',
      `
require('esbuild')
const other = '/.rifty/twins/esbuild-wasm@0.28.2/node_modules/esbuild-wasm/lib/browser.js'
if (!require('node:fs').existsSync(other)) throw Error('missing sibling in parent')
const worker = new (require('node:worker_threads').Worker)(other)
worker.on('error', e => console.log(e.code, e.message))
`,
    );
    await run(
      page,
      'node other.cjs',
      "MODULE_NOT_FOUND Cannot find module '/.rifty/twins/esbuild-wasm@0.28.2/node_modules/esbuild-wasm/lib/browser.js'",
    );
    await run(page, file, 'file=42');
  } finally {
    await closeOwner(page);
  }
});
