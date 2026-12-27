import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * `zlib.wasm`, and `brotli.wasm` likewise (ADR-0692), is read by the first operation that needs it (ADR-0640): on the headerless host, in a
 * program and in a child process, as real Node (`worker_threads`: `e2e/compressed-server.spec.ts`); a program that only loads the
 * module reads nothing; a file that does not come fails that call by name, whatever kept it.
 */
const root = process.cwd().replaceAll('\\', '/');
const ASSET = '**/zlib.wasm';
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  'load.cjs': `
const zlib = require('node:zlib');
zlib.createGzip();
console.log(zlib.constants.Z_BEST_COMPRESSION, typeof zlib.gzipSync);
`,
  'use.cjs': `
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const text = 'payload '.repeat(500);
const show = (name, bytes) => console.log(name, bytes.length, bytes.toString('base64'));
show('gzipSync', zlib.gzipSync(text));
zlib.deflate(text, async (error, bytes) => {
  show('deflate', bytes);
  const chunks = [];
  await pipeline([Buffer.from(text)], zlib.createGzip(), zlib.createGunzip(), async (source) => {
    for await (const chunk of source) chunks.push(chunk);
  });
  console.log(Buffer.concat(chunks).toString() === text, zlib.crc32(text));
});
`,
  'child.cjs': `
const child = require('node:child_process').fork('./use.cjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'brotli.cjs': `
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const text = 'payload '.repeat(500);
const show = (name, bytes) => console.log(name, bytes.length, bytes.toString('base64'));
show('brotliCompressSync', zlib.brotliCompressSync(text));
zlib.brotliCompress(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, async (error, bytes) => {
  show('brotliCompress', bytes);
  const chunks = [];
  const stages = [zlib.createBrotliCompress(), zlib.createBrotliDecompress()];
  await pipeline([Buffer.from(text)], ...stages, async (source) => {
    for await (const chunk of source) chunks.push(chunk);
  });
  console.log(Buffer.concat(chunks).toString() === text);
  try { zlib.brotliDecompressSync('not brotli'); } catch (e) { console.log(e.code, e.errno, e.message); }
});
`,
  'missing.cjs': `
const zlib = require('node:zlib');
for (const call of [() => zlib.gzipSync('a'), () => zlib.gunzip(Buffer.from('a'), () => {})]) {
  try { call(); console.log('no throw'); } catch (error) { console.log(error.message); }
}
`,
};

async function nodeStdout(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-zlib-'));
  try {
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const env = { ...process.env, FORCE_COLOR: '0' };
    return (await promisify(execFile)(process.execPath, [name], { cwd: dir, env })).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function openSandbox(page: Page): Promise<string[]> {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (/\/(?:zlib|brotli)\.wasm$/u.test(request.url())) requests.push(request.url());
  });
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Reflect.set(globalThis, 'zlibSandbox', sandbox);
      for (const [name, source] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${name}`, source);
    },
    { root, files },
  );
  return requests;
}

const run = (page: Page, command: string) =>
  page.evaluate(
    (command) =>
      Reflect.get(globalThis, 'zlibSandbox').project({ root: '/app' }).run(command).completion,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'zlibSandbox')?.dispose()),
);

for (const first of ['use.cjs', 'child.cjs', 'brotli.cjs']) {
  test(`the first compression comes from ${first}: as Node; loading the module reads no file`, async ({
    page,
    browserName,
  }) => {
    const requests = await openSandbox(page);
    expect(await run(page, 'node load.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('load.cjs'),
    });
    expect(requests).toEqual([]);
    expect(await run(page, `node ${first}`)).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout(first),
    });
    const file = first === 'brotli.cjs' ? 'brotli.wasm' : 'zlib.wasm';
    if (browserName === 'chromium')
      expect(requests.map((url) => url.slice(url.lastIndexOf('/') + 1))).toEqual([file]);
  });
}

for (const [name, reason, block] of [
  ['the host does not serve', 'HTTP 404', { status: 404, body: 'none' }],
  ['answered by a page', 'WebAssembly.Module(): ', { status: 200, body: '<!doctype html>' }],
  [
    'the browser does not get (offline, CSP)',
    'no answer (offline, another origin without CORS, or a CSP',
    undefined,
  ],
] as const) {
  test(`a file ${name} fails the call by name; the next program reads again`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
    await page
      .context()
      .route(ASSET, (route) => (block === undefined ? route.abort() : route.fulfill(block)));
    await openSandbox(page);
    const missing = await run(page, 'node missing.cjs');
    expect(missing).toMatchObject({ exitCode: 0 });
    const lines = missing.stdout.trimEnd().split('\n');
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(line).toMatch(
        /^rifty: node:zlib could not load zlib\.wasm \(http:\S+\/zlib\.wasm\): /u,
      );
      expect(line).toContain(reason);
      expect(line).toContain('Serve @riftydev/runtime-js/zlib.wasm there, or set');
    }
    await page.context().unroute(ASSET);
    expect(await run(page, 'node use.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('use.cjs'),
    });
  });
}

// `@riftydev/runtime-js/loader` runs in a page's document too, where a synchronous request takes no
// `responseType` (ADR-0640).
test('the loader in a document reads the files of node:zlib and node:crypto', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const program = `
const zlib = require('node:zlib');
module.exports = [
  zlib.gunzipSync(zlib.gzipSync('abc')).toString(),
  zlib.deflateSync('payload '.repeat(9)).toString('hex'),
  zlib.crc32('abc'),
  zlib.brotliCompressSync('payload '.repeat(9)).toString('hex'),
  require('node:crypto').scryptSync('a', 'b', 8).toString('hex'),
].join();`;
  const got = await page.evaluate(
    async ({ root, program }) => {
      const { createModuleLoader } = await import(
        `/@fs${root}/packages/runtime-js/src/module-loader/index.ts`
      );
      const { syncMirror } = await import(`/@fs${root}/packages/vfs/src/index.ts`);
      const vfs = syncMirror();
      vfs.mkdirSync('/doc', { recursive: true });
      vfs.writeFileSync('/doc/main.cjs', new TextEncoder().encode(program));
      return createModuleLoader(vfs).require('/doc/main.cjs');
    },
    { root, program },
  );
  const exported = { exports: '' };
  new Function('module', 'require', program)(exported, createRequire(import.meta.url));
  expect(got).toBe(exported.exports);
});
