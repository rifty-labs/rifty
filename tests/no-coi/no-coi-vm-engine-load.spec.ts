import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/** QuickJS is loaded at an async point before the program that selected it, or fails out loud. */
const exec = promisify(execFile);
const root = process.cwd().replaceAll('\\', '/');
const wasm = createRequire(`${root}/packages/runtime-js/package.json`).resolve(
  '@jitl/quickjs-wasmfile-release-sync/wasm',
);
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
const rewritten = 'true number\n';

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

async function openSandbox(page: Page, vmEngine?: 'quickjs' | 'rewrite'): Promise<void> {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files, vmEngine }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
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
  expect(requests.length).toBeGreaterThan(0);
  expect(await run(page, 'node vm.cjs')).toMatchObject({ exitCode: 0, stdout: isolated });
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

test('engine code that fails to load in a child ends the child, not its parent', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'firefox', unrouted);
  await openSandbox(page, 'quickjs');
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

test('engine code that fails to load at boot fails the vm call, not the sandbox', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'firefox', unrouted);
  await page.context().route(engineCode, (route) => route.abort());
  await openSandbox(page, 'quickjs');
  const failed = await run(page, 'node vm.cjs');
  expect(failed).toMatchObject({ status: 'exited', exitCode: 1, stdout: '' });
  expect(failed.stderr).toMatch(
    new RegExp(`QuickJS vm engine failed to load: (${importFailure})`, 'u'),
  );
  expect(await run(page, 'node plain.cjs')).toMatchObject({ exitCode: 0, stdout: 'plain\n' });
});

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

test('a generic worker starts QuickJS before storage; a later vm-config rewrite neither waits for it nor reports its failure', async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.context().route('**/quickjs.wasm', async (route) => {
    await held;
    await route.abort();
  });
  await page.goto('/no-coi-harness.html');
  const requested = page.waitForRequest('**/quickjs.wasm');
  const written = await evalInGenericWorker(page, {
    code: `${vmProgram}; void 0`,
    frames: [{ type: 'vm-config', engine: 'rewrite' }],
  });
  expect(written.stdout).toBe(rewritten);
  await requested;
  // An eval joins the load while it is held, so it ends after the worker handled the failure.
  await page.evaluate(
    () =>
      new Promise<void>((joined) => {
        const worker = Reflect.get(globalThis, 'vmWorker') as Worker;
        const settled = new Promise<string>((resolve) => {
          let stderr = '';
          worker.addEventListener('message', ({ data }) => {
            if (data.type === 'stderr') stderr += data.chunk;
            if (data.type === 'stdout') joined();
            if (data.type === 'result') resolve(stderr);
          });
        });
        Reflect.set(globalThis, 'vmSettled', settled);
        const code = `const load = globalThis.__rifty.quickjsModulePromise.then(
            () => console.error('loaded'), () => {});
          console.log('joined');
          await load;
          await new Promise((done) => setTimeout(done)); void 0`;
        worker.postMessage({ type: 'eval', request: { id: 2, code } });
      }),
  );
  release();
  expect(await page.evaluate(() => Reflect.get(globalThis, 'vmSettled'))).toBe('');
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
    bootstrap: `globalThis.__RIFTY_QUICKJS_WASM_URL = ${JSON.stringify(url)};`,
  });
  expect(requests.filter((requested) => requested.includes('.wasm'))).toEqual([url]);
  expect(written).toEqual({ stdout: isolated, stderr: '' });
});

for (const late of [false, true]) {
  test(`an eval and the fs request after it keep their order ${late ? 'after a late selection' : 'before ready'}`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const read = await page.evaluate(
      ({ root, late }) =>
        new Promise<unknown>((resolve, reject) => {
          const worker = new Worker(`/@fs${root}/packages/runtime-js/src/worker-entry.ts`, {
            type: 'module',
            ...(late ? { name: 'rifty-vm-engine=rewrite' } : {}),
          });
          Reflect.set(globalThis, 'vmWorker', worker);
          const send = () => {
            const code = "require('node:fs').writeFileSync('/order.txt', 'written'); void 0";
            worker.postMessage({ type: 'eval', request: { id: 1, code } });
            worker.postMessage({
              type: 'fs',
              request: { id: 2, op: 'readFile', path: '/order.txt', encoding: 'utf8' },
            });
          };
          worker.addEventListener('error', (event) => reject(new Error(event.message)));
          worker.addEventListener('message', ({ data }) => {
            if (data.type === 'ready' && late) {
              worker.postMessage({ type: 'vm-config', engine: 'quickjs' });
              send();
            }
            if (data.type === 'fs-result') resolve(data.result);
          });
          if (!late) send();
        }),
      { root, late },
    );
    expect(read).toMatchObject({ ok: true, value: 'written' });
  });
}

for (const { route, select } of [
  { route: 'a vm-config frame', select: 'frame' },
  { route: 'process.env', select: "process.env.__RIFTY_VM_ENGINE = 'quickjs';" },
  { route: 'globalThis', select: "globalThis.__RIFTY_VM_ENGINE = 'quickjs';" },
]) {
  test(`selected after boot by ${route}: a sync call throws, the next eval finds it loaded`, async ({
    page,
  }) => {
    const requests = engineRequests(page);
    await page.goto('/no-coi-harness.html');
    await page.evaluate(async (root) => {
      const worker = new Worker(
        `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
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
      expect(await evaluate(`${select} require('node:vm').runInNewContext('1')`)).toMatchObject({
        ok: false,
        message: expect.stringContaining('QuickJS vm engine not preloaded'),
      });
    }
    expect(await evaluate(`${vmProgram}; void 0`)).toMatchObject({ ok: true, stdout: isolated });
  });
}
