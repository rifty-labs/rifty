// The Worker behind `workerUrl` may be a file of the embedder's that imports rifty's entry (README of
// @riftydev/rifty): what it sets and takes in its own lines works, later its global has Node's names and
// the embedder's own (ADR-0703).
import { readFile } from 'node:fs/promises';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test("the embedder's own Worker file keeps what it took before the first program", async ({
  page,
}) => {
  let asked = 0;
  await page.context().route('**/embedder-assets/zlib.wasm', async (route) => {
    asked += 1;
    await route.fulfill({
      contentType: 'application/wasm',
      body: await readFile('packages/runtime-js/src/zlib-engine/generated/zlib.wasm'),
    });
  });
  // What `node -e` reads from there (ADR-0640).
  await page.context().route('**/embedder-assets/node-options.js', async (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: await readFile(
        'packages/runtime-js/src/internal/node-options/generated/node-options.js',
      ),
    }),
  );
  await page.context().route('**/embedder-worker.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `import '/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts';
globalThis.__RIFTY_ASSETS_URL = new URL('/embedder-assets/', location.href).href;
const { location: own, scheduler, XMLHttpRequest: Request } = self;
const names = () => ['self', 'scheduler', 'XMLHttpRequest'].map((name) => typeof globalThis[name]);
const before = names();
if (self.name !== 'rifty-no-coi-node-child/v1') {
  const channel = new BroadcastChannel('embedder');
  channel.onmessage = async () => {
    const request = new Request();
    request.open('GET', own.href, false);
    request.send();
    const task = await scheduler.postTask(() => 'ran');
    channel.postMessage({ before, after: names(), task, status: request.status });
  };
}
`,
    }),
  );
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: { workerUrl: new URL('/embedder-worker.js', location.href).href },
    });
    try {
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile(
        'pack.cjs',
        "const z = require('node:zlib'); console.log(typeof self, String(z.gunzipSync(z.gzipSync('packed'))));",
      );
      const inPlace = await project.run('node pack.cjs').completion;
      const inChild = await project.run(
        `node -e "require('node:child_process').execFile('node', ['pack.cjs'], (e, out) => process.stdout.write(String(e ?? out)))"`,
      ).completion;
      const channel = new BroadcastChannel('embedder');
      const own = await new Promise((resolve) => {
        channel.onmessage = ({ data }) => resolve(data);
        channel.postMessage('ask');
      });
      channel.close();
      return { own, programs: [inPlace, inChild].map((run) => run.stdout + run.stderr) };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(seen).toEqual({
    own: {
      before: ['object', 'object', 'function'],
      after: ['undefined', 'undefined', 'undefined'],
      task: 'ran',
      status: 200,
    },
    programs: ['undefined packed\n', 'undefined packed\n'],
  });
  expect(asked).toBeGreaterThan(0);
});

// Its lines run before rifty loads, so no look at the names of a clean Worker comes first.
test("a program sees the embedder's own global names, and the browser's not even where the embedder set them", async ({
  page,
}) => {
  await page.context().route('**/embedder-worker.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `globalThis.hostCall = (text) => 'host ' + text;
globalThis.HostClass = class {};
globalThis.hostValue = { version: 1 };
globalThis.hostPost = self.postMessage; // the browser's function, a name of the embedder's
globalThis.max = Math.max;
globalThis.webkitBridge = {};
globalThis.HostProxy = new Proxy(function HostProxy() {}, {});
Object.defineProperty(globalThis, 'hostGetter', { get: () => 'read', configurable: true });
const post = self.postMessage.bind(self);
self.postMessage = (...args) => post(...args);
self.onmessageerror = () => {};
self.webkitRequestFileSystem = () => {};
self.WorkerGlobalScope = undefined;
self.OffscreenCanvas = class {};
self.XMLHttpRequest = class extends XMLHttpRequest {};
Object.defineProperty(self, 'location', { value: new URL(location.href), configurable: true });
await import('/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts');
`,
    }),
  );
  await page.goto('/no-coi-harness.html');
  const outcome = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: { workerUrl: new URL('/embedder-worker.js', location.href).href },
    });
    try {
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile(
        'names.cjs',
        `console.log(hostCall('called'), typeof HostClass, hostValue.version, typeof hostPost, hostGetter, typeof max, typeof HostProxy, typeof webkitBridge);
console.log(...['postMessage', 'onmessageerror', 'OffscreenCanvas', 'XMLHttpRequest', 'location', 'self',
  'webkitRequestFileSystem', 'WorkerGlobalScope']
  .filter((name) => name in globalThis));`,
      );
      return await project.run('node names.cjs').completion;
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(outcome.stdout, outcome.stderr || JSON.stringify(outcome)).toBe(
    'host called function 1 function read function function object\n\n',
  );
});

// Vite's dev server assigns its `define` on a Worker's global, before the Worker's own lines.
test("a bundler's define is on the main program's global and not on a child's, as before ADR-0703", async ({
  page,
}) => {
  await page.context().route('**/embedder-worker.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `globalThis.__filename = '/bundled.js';
globalThis.__APP_VERSION__ = '1.2.3';
await import('/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts');
`,
    }),
  );
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: { workerUrl: new URL('/embedder-worker.js', location.href).href },
    });
    try {
      const project = sandbox.project({ root: '/app' });
      const line =
        'console.log(typeof __filename, globalThis.__filename, globalThis.__APP_VERSION__);';
      await project.fs.writeFile('names.mjs', line);
      await project.fs.writeFile('names.cjs', line);
      const run = async (line: string) => {
        const { stdout, stderr } = await project.run(line).completion;
        return stdout + stderr;
      };
      return [
        await run('node names.mjs'),
        await run('node names.cjs'),
        await run(
          `node -e "require('node:child_process').execFile('node', ['names.mjs'], (e, out) => process.stdout.write(String(e ?? out)))"`,
        ),
      ];
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(seen).toEqual([
    'string /bundled.js 1.2.3\n',
    'string /bundled.js 1.2.3\n',
    'undefined undefined undefined\n',
  ]);
});
