import { HEAP_GUEST, expectWorkerHeaps, pageLimit } from '../fixtures/worker-heap-limit.ts';
import { expect, test } from './fixtures/test.ts';

for (const absent of [false, true]) {
  test(`SDK heap limit in toolchain and nested Workers (memory absent: ${absent})`, async ({
    page,
    browserName,
  }) => {
    await page.goto('/no-coi-harness.html');
    const limit = await pageLimit(page, absent, browserName === 'chromium');
    const result = await page.evaluate(
      async ({ root, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const name = await sandbox.runtime.eval(
            `const { name } = globalThis[Symbol.for('rifty.realm.v1')].browserGlobals;
            if (name !== 'rifty-vm-engine=host') throw Error(name)`,
          );
          if (!name.ok) throw new Error(name.error.message);
          await sandbox.fs.mkdir('/app', { recursive: true });
          await sandbox.fs.writeFile('/app/heap.cjs', source);
          const outcome = await sandbox.project({ root: '/app' }).run('node heap.cjs').completion;
          return { exit: outcome.exitCode, out: outcome.stdout, err: outcome.stderr };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd().replaceAll('\\', '/'), source: HEAP_GUEST },
    );
    expect(result.exit, result.err).toBe(0);
    expectWorkerHeaps(result.out, limit, false);
  });
}

test('an explicit host reader takes priority over the page limit at SDK boot', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Requires a real page heap limit');
  await page.goto('/no-coi-harness.html');
  const limit = await pageLimit(page, false, true);
  const result = await page.evaluate(
    async ({ root, limit }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const base = new URL(`/@fs${root}/packages/`, location.href);
      const entry = `
      import { installEngineHeapStatistics } from "${base}runtime-js/src/index.ts";
      installEngineHeapStatistics(() => ({}));
      globalThis.removeReading = () => installEngineHeapStatistics(null);
      await import("${base}workbench/src/workers/no-coi-toolchain-worker.ts");
    `;
      const workerUrl = URL.createObjectURL(new Blob([entry], { type: 'text/javascript' }));
      try {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: { workerUrl },
        });
        try {
          return await sandbox.runtime.eval(`
          const read = () => require('node:v8').getHeapStatistics().heap_size_limit;
          try { read(); throw Error('host reader lost'); }
          catch (error) {
            if (error.feature !== 'v8.getHeapStatistics.heap_size_limit') throw error;
          }
          globalThis.removeReading();
          if (read() !== ${limit}) throw Error('page reading lost');
        `);
        } finally {
          sandbox.dispose();
        }
      } finally {
        URL.revokeObjectURL(workerUrl);
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), limit },
  );
  expect(result, result.error?.message).toMatchObject({ ok: true });
});

test('generic runtime reads the boot limit on immediate eval and reset', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Requires a real page heap limit');
  await page.goto('/no-coi-harness.html');
  const limit = await pageLimit(page, false);
  await page.evaluate(
    async ({ root, limit }) => {
      const { spawnRuntime } = await import(`/@fs${root}/packages/runtime-js/src/host.ts`);
      const runtime = spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        vmEngine: 'host',
      });
      try {
        for (const reset of [false, true]) {
          if (reset) await runtime.reset();
          const result = await runtime.eval(`
          if (globalThis.name !== 'rifty-vm-engine=host') throw Error(globalThis.name);
          if (require('node:v8').getHeapStatistics().heap_size_limit !== ${limit})
            throw Error('wrong limit');
        `);
          if (!result.ok) throw new Error(result.error.message);
        }
      } finally {
        runtime.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), limit },
  );
});
