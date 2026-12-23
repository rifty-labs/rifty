// ADR-0629. No-COI toolchain realms report 1 CPU (no-COI decision I7) and take no cap; a
// guest-owned toolchain child agrees on every reading. The generic SDK Worker sees
// min(host logical cores, maxCpus), default 4, in its realm and its same-realm thread.
import { CHILD, CHILD_PROBE, READ, THREAD } from '../fixtures/guest-cpu-count.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const toolchain = {
  workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
};

test('toolchain realms read 1 CPU; a guest-owned child agrees on every reading', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, toolchain, probe, child }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain,
      });
      try {
        await sandbox.fs.mkdir('/app', { recursive: true });
        await sandbox.fs.writeFile('/app/probe.cjs', probe);
        await sandbox.fs.writeFile('/app/child.cjs', child);
        const outcome = await sandbox.project({ root: '/app' }).run('node probe.cjs').completion;
        return { exit: outcome.exitCode, out: outcome.stdout, err: outcome.stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, toolchain, probe: CHILD_PROBE, child: CHILD },
  );
  expect(result.exit, result.err).toBe(0);
  // A project command runs in the toolchain realm, shared with the toolchain's own code: its
  // navigator stays the browser's (compat process.md ⚠️); the child's realm is the guest's.
  const host = await page.evaluate(() => navigator.hardwareConcurrency);
  expect(JSON.parse(result.out)).toEqual({ main: [1, 1, host], child: [1, 1, 1] });
});

test('toolchain mode refuses maxCpus before any effect', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const refused = await page.evaluate(
    async ({ root, toolchain }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const registrations = (await navigator.serviceWorker.getRegistrations()).length;
      try {
        await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain,
          maxCpus: 2,
        } as never);
        return 'admitted';
      } catch (error) {
        const after = (await navigator.serviceWorker.getRegistrations()).length;
        return `${(error as Error).name}: ${(error as Error).message} (${after - registrations})`;
      }
    },
    { root, toolchain },
  );
  expect(refused).toBe(
    'TypeError: sandbox maxCpus does not apply to toolchain mode: its realms report 1 CPU (0)',
  );
});

for (const row of [
  { name: 'default', cap: (_: number) => undefined, seen: (h: number) => Math.min(h, 4) },
  { name: 'maxCpus 2', cap: (_: number) => 2, seen: (h: number) => Math.min(h, 2) },
  { name: 'maxCpus above the host', cap: (h: number) => h + 3, seen: (h: number) => h },
]) {
  test(`generic SDK guest CPU count: ${row.name}`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const host = await page.evaluate(() => navigator.hardwareConcurrency);
    const result = await page.evaluate(
      async ({ root, maxCpus, read, thread }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
          ...(maxCpus === undefined ? {} : { maxCpus }),
        });
        let out = '';
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout') out += event.chunk;
        });
        try {
          const lines: unknown[] = [];
          // A reset Worker starts from the same captured configuration.
          for (const reset of [false, true]) {
            if (reset) await sandbox.runtime.reset();
            out = '';
            await sandbox.fs.writeFile('/thread.cjs', thread);
            const result = await sandbox.runtime.eval(`${read}
            const { Worker } = require('node:worker_threads');
            new Worker('/thread.cjs').once('message', (thread) =>
              console.log(JSON.stringify({ main: read(), thread })));`);
            if (!result.ok) throw new Error(result.error.message);
            for (let i = 0; i < 200 && !out.includes('\n'); i++)
              await new Promise((resolve) => setTimeout(resolve, 25));
            lines.push(JSON.parse(out));
          }
          return { lines, host: navigator.hardwareConcurrency };
        } finally {
          sandbox.dispose();
        }
      },
      { root, maxCpus: row.cap(host), read: READ, thread: THREAD },
    );
    const n = row.seen(host);
    const seen = { main: [n, n, n], thread: [n, n, n] };
    expect(result.lines).toEqual([seen, seen]);
    expect(result.host).toBe(host);
  });
}
