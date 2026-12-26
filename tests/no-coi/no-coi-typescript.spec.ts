import {
  type NativeRun,
  hostReport,
  nativeReport,
  nativeTypeScriptRuns,
  typeScriptFailures,
  typeScriptFiles,
  typeScriptLines,
  typeScriptPrograms,
} from '../fixtures/typescript-programs.ts';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * TypeScript on the headerless host (ADR-0680): a program, its imports and a child process as real
 * Node; JavaScript asks for no `amaro.wasm`; a file that does not come fails the `.ts` by name.
 */
const root = process.cwd().replaceAll('\\', '/');
const ASSET = '**/amaro.wasm';
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  ...typeScriptFiles,
  ...typeScriptFailures,
  'plain.js': "console.log('js', process.features.typescript);\n",
  'child.cjs': `
const child = require('node:child_process').fork('./entry.ts', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'missing.cjs': `
try { require('./cfg.ts'); console.log('no throw'); } catch (error) { console.log(error.message); }
import('./cfg.ts').then(() => console.log('no throw'), (error) => {
  console.log(error.message);
  console.log('alive', require('./plain.json').a);
});
`,
  'plain.json': '{ "a": 1 }',
};

async function openSandbox(page: Page): Promise<string[]> {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/amaro.wasm')) requests.push(request.url());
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
      Reflect.set(globalThis, 'typescriptSandbox', sandbox);
      await sandbox.fs.mkdir('/app/m', { recursive: true });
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
      Reflect.get(globalThis, 'typescriptSandbox').project({ root: '/app' }).run(command)
        .completion as Promise<{ exitCode: number; stdout: string; stderr: string }>,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'typescriptSandbox')?.dispose()),
);

test('every way a program runs a .ts prints what Node prints; JavaScript reads no file', async ({
  page,
  browserName,
}) => {
  const expected = nativeTypeScriptRuns();
  const requests = await openSandbox(page);
  expect(await run(page, 'node plain.js')).toMatchObject({ exitCode: 0, stdout: 'js strip\n' });
  expect(requests).toEqual([]);
  for (const name of typeScriptPrograms) {
    const node = expected.get(name);
    expect(node, name).toMatchObject({ status: 0 });
    expect(await run(page, `node ${name}`), name).toMatchObject({
      exitCode: 0,
      stdout: node?.stdout,
    });
  }
  expect(await run(page, 'node child.cjs')).toMatchObject({
    exitCode: 0,
    stdout: 'entry true 1\nchild-close 0\n',
  });
  // The commands of this host share a realm, the child has its own: a read each.
  if (browserName === 'chromium') expect(requests.length).toBe(2);
  for (const line of typeScriptLines) {
    const node = expected.get(line);
    expect(node, line).toMatchObject({ status: 0 });
    expect(await run(page, line), line).toMatchObject({ exitCode: 0, stdout: node?.stdout });
  }
  for (const name of Object.keys(typeScriptFailures)) {
    const node = expected.get(name);
    expect(node, name).toMatchObject({ status: 1, stdout: '' });
    const { exitCode, stdout, stderr } = await run(page, `node ${name}`);
    expect({ exitCode, stdout }, name).toEqual({ exitCode: 1, stdout: '' });
    expect(hostReport(stderr), name).toContain(nativeReport(node as NativeRun));
  }
});

for (const [name, reason, block] of [
  ['the host does not serve', 'HTTP 404', { status: 404, body: 'none' }],
  ['answered by a page', 'WebAssembly.Module(): ', { status: 200, body: '<!doctype html>' }],
  [
    'the browser does not get (offline, CSP)',
    'no answer (offline, another origin without CORS, or a CSP',
    undefined,
  ],
] as const) {
  test(`a file ${name} fails the .ts by name; the program lives on, the next one reads again`, async ({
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
    expect(lines.length).toBe(3);
    expect(lines.pop()).toBe('alive 1');
    for (const line of lines) {
      expect(line).toMatch(
        /^rifty: TypeScript could not load amaro\.wasm \(http:\S+\/amaro\.wasm\): /u,
      );
      expect(line).toContain(reason);
      expect(line).toContain('Serve @riftydev/runtime-js/amaro.wasm there, or set');
    }
    // The program itself is the `.ts`: the report names the file, not `const n: number`.
    const main = await run(page, 'node plain.ts');
    expect(main).toMatchObject({ exitCode: 1, stdout: '' });
    expect(main.stderr).toContain('rifty: TypeScript could not load amaro.wasm (http');
    await page.context().unroute(ASSET);
    expect(await run(page, 'node plain.ts')).toMatchObject({ exitCode: 0, stdout: 'plain 1\n' });
  });
}
