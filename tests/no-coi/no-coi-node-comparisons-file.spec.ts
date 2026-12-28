import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * `node-comparisons.js` (ADR-0640) on the headerless host: read by the first deep comparison of a program or a child
 * process, as real Node; a program that only loads the module reads nothing; a file that does not come
 * fails that call by name, and the next program reads again.
 */
const root = process.cwd().replaceAll('\\', '/');
const ASSETS = /\/node-comparisons\.js$/u;
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  'load.cjs': `
const assert = require('node:assert');
assert.strictEqual(typeof require('node:util').isDeepStrictEqual, 'function');
console.log(typeof assert.deepStrictEqual);
`,
  'use.cjs': `
const assert = require('node:assert');
const { isDeepStrictEqual } = require('node:util');
const value = (n) => ({ map: new Map([[{ n }, new Set([[n]])]]), bytes: Buffer.from([n]), date: new Date(n) });
function program() { isDeepStrictEqual({ get x() { throw new Error('mine'); } }, { x: 1 }); }
try { program(); } catch (error) { console.log(error.message, error.stack.split('\\n').findIndex((line) => line.includes('at program'))); }
console.log(isDeepStrictEqual(value(1), value(1)), isDeepStrictEqual(value(1), value(2)));
assert.deepStrictEqual(value(1), value(1));
try { assert.deepStrictEqual({ a: [1, 2] }, { a: [1, 3] }); } catch (error) { console.log(error.code, error.message); }
`,
  'child.cjs': `
const child = require('node:child_process').fork('./use.cjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'missing.cjs': `
const assert = require('node:assert');
assert.strictEqual(1, 1);
for (const call of [() => require('node:util').isDeepStrictEqual({}, {}), () => assert.deepStrictEqual({}, {})])
  try { call(); console.log('no throw'); } catch (error) { console.log(error.message); }
`,
};

async function nodeStdout(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-deep-'));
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
  test(`the first use comes from ${first}: as Node; loading the module reads no file`, async ({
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
    if (browserName === 'chromium') expect(requests).toEqual(['/node-comparisons.js']);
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
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(line).toContain(
        'rifty: assert.deepEqual / util.isDeepStrictEqual could not load node-comparisons.js (http:',
      );
      expect(line).toContain(reason);
      expect(line).toContain('Serve @riftydev/runtime-js/node-comparisons.js there, or set');
    }
    await page.context().unroute(ASSETS);
    expect(await run(page, 'node use.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('use.cjs'),
    });
  });
}
