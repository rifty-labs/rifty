import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * `fs-cp.js` and `v8-serdes.js` (ADR-0640) on the headerless host: read by the first copied tree and the
 * first serializer of a program or a child process, as real Node; a program that only loads the modules
 * reads nothing; a file that does not come fails that call by name, and the next program reads again.
 */
const root = process.cwd().replaceAll('\\', '/');
const ASSETS = /\/(?:fs-cp|v8-serdes)\.js$/u;
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  'load.cjs': `
const fs = require('node:fs');
const v8 = require('node:v8');
class Mine extends v8.DefaultSerializer {}
fs.copyFileSync('load.cjs', 'loaded.txt');
console.log(typeof fs.cpSync, typeof v8.startupSnapshot, Mine.prototype instanceof v8.Serializer, Object.keys(v8.Deserializer.prototype));
`,
  'use.cjs': `
const fs = require('node:fs');
const v8 = require('node:v8');
fs.mkdirSync('tree/in', { recursive: true });
fs.writeFileSync('tree/in/a.txt', 'a');
fs.symlinkSync('a.txt', 'tree/in/link');
fs.cpSync('tree', 'copied', { recursive: true, filter: (from) => !from.endsWith('b') });
console.log(fs.readdirSync('copied', { recursive: true }).sort(), fs.readFileSync('copied/in/link', 'utf8'));
const value = { map: new Map([[1n, [new Date(0), /x/gu]]]), bytes: new Uint8Array([1, 2]) };
const bytes = v8.serialize(value);
console.log(bytes.toString('hex'), v8.deserialize(bytes));
fs.cp('tree', 'tree/in/deep', { recursive: true }, (error) => console.log(error.code));
`,
  'child.cjs': `
const child = require('node:child_process').fork('./use.cjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'missing.cjs': `
const fs = require('node:fs');
const v8 = require('node:v8');
fs.mkdirSync('tree', { recursive: true });
for (const call of [() => fs.cpSync('tree', 'none', { recursive: true }), () => v8.serialize(1), () => new v8.Deserializer(Buffer.alloc(2))])
  try { call(); console.log('no throw'); } catch (error) { console.log(error.message); }
fs.promises.cp('tree', 'none', { recursive: true }).catch((error) => console.log(error.message, fs.existsSync('none')));
`,
};

async function nodeStdout(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-cp-v8-'));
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
    const name = ASSETS.exec(request.url())?.[0];
    if (name !== undefined) requests.push(name);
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
      Reflect.set(globalThis, 'filesSandbox', sandbox);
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
      Reflect.get(globalThis, 'filesSandbox').project({ root: '/app' }).run(command).completion,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'filesSandbox')?.dispose()),
);

for (const first of ['use.cjs', 'child.cjs']) {
  test(`the first use comes from ${first}: as Node; loading the modules reads no file`, async ({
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
    if (browserName === 'chromium') expect(requests).toEqual(['/fs-cp.js', '/v8-serdes.js']);
  });
}

for (const [name, reason, block] of [
  ['the host does not serve', 'HTTP 404', { status: 404, body: 'none' }],
  ['answered by a page', "Unexpected token '<'", { status: 200, body: '<!doctype html>' }],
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
      .route(ASSETS, (route) => (block === undefined ? route.abort() : route.fulfill(block)));
    await openSandbox(page);
    const missing = await run(page, 'node missing.cjs');
    expect(missing).toMatchObject({ exitCode: 0 });
    const lines = missing.stdout.trimEnd().split('\n');
    expect(lines.length).toBe(4);
    for (const [i, file] of ['fs-cp', 'v8-serdes', 'v8-serdes', 'fs-cp'].entries()) {
      const neededBy = file === 'fs-cp' ? 'fs.cp()' : 'node:v8';
      expect(lines[i]).toContain(`rifty: ${neededBy} could not load ${file}.js (http:`);
      expect(lines[i]).toContain(reason);
      expect(lines[i]).toContain(`Serve @riftydev/runtime-js/${file}.js there, or set`);
    }
    expect(lines[3]?.endsWith(' false')).toBe(true);
    await page.context().unroute(ASSETS);
    expect(await run(page, 'node use.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('use.cjs'),
    });
  });
}
