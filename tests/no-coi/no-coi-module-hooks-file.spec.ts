import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * `module-hooks.js` (ADR-0640) on the headerless host: read by the first `module.registerHooks()` of a
 * program or a child process, as real Node; a program without hooks reads nothing; a file that does
 * not come fails that call by name and leaves the loader as it was, and the next program reads again.
 */
const root = process.cwd().replaceAll('\\', '/');
const ASSET = '**/module-hooks.js';
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  'dep.cjs': `exports.name = 'dep';`,
  'esm.mjs': `import dep from './dep.cjs'; export default [dep.name, import.meta.url.split('/').pop()];`,
  'plain.mjs': `
import { registerHooks } from 'node:module';
import value from './esm.mjs';
console.log(typeof registerHooks, value);
`,
  'main.cjs': `
console.log(require('./dep.cjs').name, require.main === module);
import('./esm.mjs').then((m) => console.log(m.default));
`,
  'use.mjs': `
import { createRequire, registerHooks } from 'node:module';
const seen = [];
const hook = registerHooks({
  resolve(specifier, context, next) {
    seen.push(specifier);
    return specifier === 'virtual:x'
      ? { url: specifier, format: 'module', shortCircuit: true }
      : next(specifier, context);
  },
  load: (url, context, next) =>
    url === 'virtual:x'
      ? { format: 'module', source: 'export default 42', shortCircuit: true }
      : next(url, context),
});
// Synchronous: the next statement's require is under the hook.
const dep = createRequire(import.meta.url)('./dep.cjs');
console.log(dep.name, (await import('virtual:x')).default, (await import('./esm.mjs')).default, seen);
hook.deregister();
console.log((await import('virtual:x')).default);
`,
  'child.cjs': `
const child = require('node:child_process').fork('./use.mjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'missing.cjs': `
const { registerHooks } = require('node:module');
for (let i = 0; i < 2; i++)
  try { registerHooks({ resolve: (s, c, next) => next(s, c) }); console.log('no throw'); } catch (error) { console.log(error.message); }
import('./esm.mjs').then((m) => console.log(require('./dep.cjs').name, m.default.join()));
`,
};

async function nodeStdout(...args: string[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-hooks-'));
  try {
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const env = { ...process.env, FORCE_COLOR: '0' };
    return (await promisify(execFile)(process.execPath, args, { cwd: dir, env })).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function openSandbox(page: Page): Promise<string[]> {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/module-hooks.js')) requests.push(request.url());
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
      Reflect.set(globalThis, 'hooksSandbox', sandbox);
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
      Reflect.get(globalThis, 'hooksSandbox').project({ root: '/app' }).run(command).completion,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'hooksSandbox')?.dispose()),
);

for (const first of ['use.mjs', 'child.cjs']) {
  test(`the first registration comes from ${first}: as Node; a program without hooks reads no file`, async ({
    page,
    browserName,
  }) => {
    const requests = await openSandbox(page);
    expect(await run(page, 'node plain.mjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('plain.mjs'),
    });
    // `--import` hands every main to the ES module loader, a CommonJS one too: no hook, no file.
    expect(await run(page, 'node --import ./plain.mjs main.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('--import', './plain.mjs', 'main.cjs'),
    });
    expect(requests).toEqual([]);
    expect(await run(page, `node ${first}`)).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout(first),
    });
    if (browserName === 'chromium') expect(requests.length).toBe(1);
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
  test(`a file ${name} fails the registration by name; the next program reads again`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
    await page
      .context()
      .route(ASSET, (route) => (block === undefined ? route.abort() : route.fulfill(block)));
    await openSandbox(page);
    expect(await run(page, 'node --import ./plain.mjs main.cjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('--import', './plain.mjs', 'main.cjs'),
    });
    const missing = await run(page, 'node missing.cjs');
    expect(missing).toMatchObject({ exitCode: 0 });
    const lines = missing.stdout.trimEnd().split('\n');
    expect(lines.length).toBe(3);
    for (const line of lines.slice(0, 2)) {
      expect(line).toMatch(
        /^rifty: module\.registerHooks\(\) could not load module-hooks\.js \(http:\S+\/module-hooks\.js\): /u,
      );
      expect(line).toContain(reason);
      expect(line).toContain('Serve @riftydev/runtime-js/module-hooks.js there, or set');
    }
    expect(lines[2]).toBe('dep dep,esm.mjs');
    await page.context().unroute(ASSET);
    expect(await run(page, 'node use.mjs')).toMatchObject({
      exitCode: 0,
      stdout: await nodeStdout('use.mjs'),
    });
  });
}
