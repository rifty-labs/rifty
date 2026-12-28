import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { type Page, type Route, expect, test } from './fixtures/test.ts';

/** QuickJS is loaded at an async point before the program that selected it, or fails out loud. */
const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');
const wasm = createRequire(`${root}/packages/runtime-js/package.json`).resolve(
  '@jitl/quickjs-wasmfile-release-sync/wasm',
);
// `?source`: the Worker from sources, where the engine's code is a file of this name.
const engineCode = '**/builtins/vm/quickjs-engine.ts*';
/** Chromium, WebKit. */
const importFailure =
  'Failed to fetch dynamically imported module|Importing a module script failed';
const unrouted = 'Playwright does not route a module import made by a Firefox worker';

const vmProgram = `
const vm = require('node:vm');
globalThis.hostProbe = 1;
console.log(vm.runInNewContext('[]') instanceof Array, vm.runInNewContext('typeof hostProbe'));
`;
const parentProgram = `
const child = require('node:child_process').fork('./vm.cjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`;
const files = {
  'vm.cjs': vmProgram,
  'parent.cjs': parentProgram,
  'plain.cjs': "console.log('plain');",
};
const isolated = 'false undefined\n';
const rewritten = 'true undefined\n';

interface Run {
  readonly status: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function engineRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (/quickjs-engine\.ts|\/membrane\.ts|quickjs-emscripten-core|\.wasm/u.test(request.url()))
      urls.push(request.url());
  });
  return urls;
}

async function openSandbox(page: Page, vmEngine?: 'quickjs' | 'host'): Promise<void> {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files, vmEngine }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        },
        ...(vmEngine === undefined ? {} : { vmEngine }),
      });
      Reflect.set(globalThis, 'vmSandbox', sandbox);
      for (const [name, source] of Object.entries(files))
        await sandbox.fs.writeFile(`/vm/${name}`, source);
    },
    { root, files, vmEngine },
  );
}

function run(page: Page, command: string): Promise<Run> {
  return page.evaluate(
    (command) =>
      Reflect.get(globalThis, 'vmSandbox').project({ root: '/vm' }).run(command).completion,
    command,
  );
}

// The host's part (ADR-0352): the dev server publishes no `/quickjs.wasm`.
test.beforeEach(async ({ context }) => {
  await context.route('**/quickjs.wasm', (route) =>
    route.fulfill({ path: wasm, contentType: 'application/wasm' }),
  );
});

test.afterEach(async ({ page }) => {
  await page.evaluate(() => {
    Reflect.get(globalThis, 'vmSandbox')?.dispose();
    Reflect.get(globalThis, 'vmWorker')?.terminate();
  });
});

test('vmEngine quickjs: the program and its child run on the real realm, as Node', async ({
  page,
}) => {
  const oracle = await exec(process.execPath, ['-e', vmProgram], { env: { NO_COLOR: '1' } });
  expect(oracle.stdout).toBe(isolated);
  const requests = engineRequests(page);
  await openSandbox(page, 'quickjs');
  expect(await run(page, 'node vm.cjs')).toMatchObject({ exitCode: 0, stdout: isolated });
  // With what runs a program, installed after opening (ADR-0620); the first program waited for it.
  expect(requests.length).toBeGreaterThan(0);
  const child = await run(page, 'node parent.cjs');
  expect(child, child.stderr).toMatchObject({
    exitCode: 0,
    stdout: `${isolated}child-close 0\n`,
  });
});

test('default engine: neither the owner nor a child requests QuickJS', async ({ page }) => {
  const requests = engineRequests(page);
  await openSandbox(page);
  expect(await run(page, 'node vm.cjs')).toMatchObject({ exitCode: 0, stdout: rewritten });
  const child = await run(page, 'node parent.cjs');
  expect(child, child.stderr).toMatchObject({
    exitCode: 0,
    stdout: `${rewritten}child-close 0\n`,
  });
  expect(requests).toEqual([]);
});

test('an unknown name in the environment ends the child that uses vm, not its parent', async ({
  page,
}) => {
  await openSandbox(page);
  const refused = await run(page, '__RIFTY_VM_ENGINE=rewrite node parent.cjs');
  expect(refused, refused.stderr).toMatchObject({ exitCode: 0, stdout: 'child-close 1\n' });
  expect(refused.stderr).toContain("Unsupported node:vm engine 'rewrite': use 'host' (default) or");
});

test('engine code that fails to load in a child ends the child, not its parent', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'firefox', unrouted);
  await openSandbox(page, 'quickjs');
  // The owner's engine loads when what runs a program installs, after opening (ADR-0620).
  expect(await run(page, 'node plain.cjs')).toMatchObject({ exitCode: 0, stdout: 'plain\n' });
  await page.context().route(engineCode, (route) => route.abort());
  const failed = await run(page, 'node parent.cjs');
  expect(failed, failed.stderr).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'child-close 1\n',
  });
  expect(failed.stderr).toMatch(new RegExp(importFailure, 'u'));
  expect(await run(page, 'node vm.cjs')).toMatchObject({ exitCode: 0, stdout: isolated });
});

for (const [what, url] of [
  ['engine code', engineCode],
  ['the WASM', '**/quickjs.wasm'],
] as const) {
  test(`${what} that fails to load in the owner fails the vm call, not the sandbox; restart recovers`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', unrouted);
    const abort = (route: Route) => route.abort();
    await page.context().route(url, abort);
    await openSandbox(page, 'quickjs');
    const failed = await run(page, 'node vm.cjs');
    expect(failed).toMatchObject({ status: 'exited', exitCode: 1, stdout: '' });
    expect(failed.stderr).toMatch(/QuickJS vm engine failed to load: /u);
    expect(await run(page, 'node plain.cjs')).toMatchObject({ exitCode: 0, stdout: 'plain\n' });
    expect(
      await page.evaluate(async () => {
        const sandbox = Reflect.get(globalThis, 'vmSandbox');
        await sandbox.fs.writeFile('/vm/still.txt', 'fs works');
        return new TextDecoder().decode(await sandbox.fs.readFile('/vm/still.txt'));
      }),
    ).toBe('fs works');
    await page.context().unroute(url, abort);
    await page.evaluate(() =>
      Reflect.get(globalThis, 'vmSandbox').restart({ preview: { src: '' } }),
    );
    expect(await run(page, 'node vm.cjs')).toMatchObject({ exitCode: 0, stdout: isolated });
  });
}

/** Runs `code` as the first eval of a raw generic worker that gets `frames` at construction. */
function evalInGenericWorker(
  page: Page,
  options: { code: string; bootstrap?: string; frames?: readonly unknown[] },
): Promise<{ stdout: string; stderr: string }> {
  return page.evaluate(
    ({ root, code, bootstrap, frames }) =>
      new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const entry = new URL(`/@fs${root}/packages/runtime-js/src/worker-entry.ts`, location.href);
        const source = `import ${JSON.stringify(entry.href)};\n${bootstrap}`;
        const worker = new Worker(
          bootstrap === undefined
            ? entry
            : URL.createObjectURL(new Blob([source], { type: 'text/javascript' })),
          { type: 'module' },
        );
        const written = { stdout: '', stderr: '' };
        Reflect.set(globalThis, 'vmWorker', worker);
        worker.addEventListener('error', (event) => reject(new Error(event.message)));
        worker.addEventListener('message', ({ data }) => {
          if (data.type === 'stdout' || data.type === 'stderr')
            written[data.type as 'stdout' | 'stderr'] += data.chunk;
          if (data.type === 'result') resolve(written);
        });
        for (const frame of frames) worker.postMessage(frame);
        worker.postMessage({ type: 'eval', request: { id: 1, code } });
      }),
    { root, frames: [], ...options },
  );
}

test('a vm-config host sent at construction decides before the load: no QuickJS request', async ({
  page,
}) => {
  const requests = engineRequests(page);
  await page.goto('/no-coi-harness.html');
  const written = await evalInGenericWorker(page, {
    code: `${vmProgram}; void 0`,
    bootstrap: "globalThis.__RIFTY_VM_ENGINE = 'quickjs';",
    frames: [{ type: 'vm-config', engine: 'host' }],
  });
  expect(written.stdout).toBe(rewritten);
  expect(requests).toEqual([]);
});

test('a wrapper publishes the WASM URL after its static import of the worker (ADR-0352)', async ({
  page,
}) => {
  const requests = engineRequests(page);
  await page
    .context()
    .route('**/published.wasm', (route) =>
      route.fulfill({ path: wasm, contentType: 'application/wasm' }),
    );
  await page.goto('/no-coi-harness.html');
  const url = new URL('/published.wasm', page.url()).href;
  const written = await evalInGenericWorker(page, {
    code: `${vmProgram}; void 0`,
    bootstrap: `globalThis.__RIFTY_VM_ENGINE = 'quickjs'; globalThis.__RIFTY_QUICKJS_WASM_URL = ${JSON.stringify(url)};`,
  });
  expect(requests.filter((requested) => requested.includes('.wasm'))).toEqual([url]);
  expect(written).toEqual({ stdout: isolated, stderr: '' });
});

test('an eval and the fs request after it, both sent before ready, keep their order', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const read = await page.evaluate(
    (root) =>
      new Promise<unknown>((resolve, reject) => {
        const worker = new Worker(`/@fs${root}/packages/runtime-js/src/worker-entry.ts`, {
          type: 'module',
        });
        Reflect.set(globalThis, 'vmWorker', worker);
        worker.addEventListener('error', (event) => reject(new Error(event.message)));
        worker.addEventListener('message', ({ data }) => {
          if (data.type === 'fs-result') resolve(data.result);
        });
        const code = "require('node:fs').writeFileSync('/order.txt', 'written'); void 0";
        worker.postMessage({ type: 'eval', request: { id: 1, code } });
        worker.postMessage({
          type: 'fs',
          request: { id: 2, op: 'readFile', path: '/order.txt', encoding: 'utf8' },
        });
      }),
    root,
  );
  expect(read).toMatchObject({ ok: true, value: 'written' });
});

for (const { route, select } of [
  { route: 'a vm-config frame', select: 'frame' },
  { route: 'process.env', select: "process.env.__RIFTY_VM_ENGINE = 'quickjs';" },
  { route: 'globalThis', select: "globalThis.__RIFTY_VM_ENGINE = 'quickjs';" },
]) {
  test(`selected after boot by ${route}: never loaded, the vm call throws`, async ({ page }) => {
    const requests = engineRequests(page);
    await page.goto('/no-coi-harness.html');
    await page.evaluate(async (root) => {
      const worker = new Worker(
        `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
        { type: 'module' },
      );
      Reflect.set(globalThis, 'vmWorker', worker);
      await new Promise<void>((resolve, reject) => {
        worker.addEventListener('error', (event) => reject(new Error(event.message)));
        worker.addEventListener('message', ({ data }) => {
          if (data.type === 'toolchain-ready') resolve();
        });
      });
    }, root);
    const evaluate = (code: string) =>
      page.evaluate(
        (code) =>
          new Promise<{ ok: boolean; message?: string; stdout: string }>((resolve) => {
            const worker = Reflect.get(globalThis, 'vmWorker') as Worker;
            let stdout = '';
            const receive = ({ data }: MessageEvent) => {
              if (data.type === 'stdout') stdout += data.chunk;
              if (data.type !== 'result') return;
              worker.removeEventListener('message', receive);
              resolve({ ok: data.result.ok, message: data.result.error?.message, stdout });
            };
            worker.addEventListener('message', receive);
            worker.postMessage({ type: 'eval', request: { id: 1, code } });
          }),
        code,
      );
    expect(await evaluate(`${vmProgram}; void 0`)).toMatchObject({ ok: true, stdout: rewritten });
    expect(requests).toEqual([]);
    if (select === 'frame') {
      await page.evaluate(() =>
        Reflect.get(globalThis, 'vmWorker').postMessage({ type: 'vm-config', engine: 'quickjs' }),
      );
    } else {
      expect(await evaluate(`${select} void 0`)).toMatchObject({ ok: true });
    }
    expect(await evaluate(`${vmProgram}; void 0`)).toMatchObject({
      ok: false,
      message: expect.stringContaining('QuickJS vm engine not preloaded'),
    });
    expect(requests).toEqual([]);
  });
}
