// The Worker behind `workerUrl` may be a file of the embedder's that imports rifty's entry (README of
// @riftydev/rifty): what it sets and takes in its own lines works, later its global has Node's names (ADR-0703).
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
