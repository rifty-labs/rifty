import { RESTART_LIVENESS_TIMEOUT_MS } from '../../packages/rifty/src/sandbox-restart.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// dispose() waits, bounded, for the Worker's writes to reach real OPFS (user decision 2026-12-26).
// A sandbox opened right after it in the namespace, awaited or not, reads them back from disk
// (page clock real here).
const root = process.cwd().replaceAll('\\', '/');
const PORT = 5194;

/**
 * Opens a required-OPFS sandbox in `namespace` with a resident bin at `/res` whose `cli.js` is
 * `cli`, then runs `body` with `sandbox`, `open` (the same options), `start` (the resident),
 * `read(sandbox, paths)` and `elapsed(promise)`. `body` disposes what it opens.
 */
function inPage<T>(page: Page, namespace: string, cli: string, body: string): Promise<T> {
  return page.evaluate(
    async ({ root, namespace, cli, body, port }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (extra: Record<string, unknown> = {}) =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
          ...extra,
        });
      const sandbox = await open();
      const read = async (
        from: { fs: { readFile(path: string, encoding: 'utf8'): Promise<string> } },
        paths: readonly string[],
      ) => {
        const disk: Record<string, string> = {};
        for (const path of paths)
          disk[path] = await from.fs
            .readFile(path, 'utf8')
            .catch((error: { code?: string }) => String(error.code));
        return disk;
      };
      const elapsed = async (pending: Promise<unknown>) => {
        const start = performance.now();
        const value = await pending;
        return { value, ms: performance.now() - start };
      };
      await sandbox.fs.writeFile(
        '/res/node_modules/w/package.json',
        '{"name":"w","type":"commonjs"}',
      );
      await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
      const binPath = '/res/node_modules/.bin/w';
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../w/cli.js');\n");
      const start = () => sandbox.toolchain.startBin({ cwd: '/res', binPath, args: [], port });
      try {
        const run = new Function(
          'sdk',
          'sandbox',
          'open',
          'start',
          'read',
          'elapsed',
          `return (async () => {${body}})()`,
        );
        return await run(sdk, sandbox, open, start, read, elapsed);
      } finally {
        void sandbox.dispose();
      }
    },
    { root, namespace, cli, body, port: PORT },
  ) as Promise<T>;
}

const listen = `require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`;
/** A resident that runs `write` (with `v`, the request's `?v=`) on each request, then answers. */
const writer = (write: string) => `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
require('node:http').createServer((q, s) => {
  const v = new URL(q.url, 'http://x').searchParams.get('v');
  ${write}
  s.end('written ' + v);
}).listen(${PORT});`;
// Two writes: the second follows the first admission by < 100 ms, so the replica spaces it (ADR-0643).
const twoWrites = writer(`fs.writeFileSync('/res/out/a' + v + '.txt', 'A' + v);
fs.writeFileSync('/res/out/b' + v + '.txt', 'B' + v);`);

test('a running resident wrote; dispose() at once, not awaited: the next opening reads it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage(
    page,
    'kit-dispose-plain',
    twoWrites,
    `
    const resident = await start();
    const answer = await (await fetch(resident.previewUrl + '?v=1')).text();
    void sandbox.dispose(); // the host does not wait
    const fresh = await open();
    try {
      return { answer, disk: await read(fresh, ['/res/out/a1.txt', '/res/out/b1.txt']) };
    } finally {
      void fresh.dispose();
    }
    `,
  );
  expect(observed).toEqual({
    answer: 'written 1',
    disk: { '/res/out/a1.txt': 'A1', '/res/out/b1.txt': 'B1' },
  });
});

test('dispose() awaited reports a landed flush; the next opening reads both rounds', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage(
    page,
    'kit-dispose-awaited',
    twoWrites,
    `
    const resident = await start();
    const answer = await (await fetch(resident.previewUrl + '?v=1')).text();
    const report = await sandbox.dispose();
    const second = await open();
    const again = await second.toolchain.startBin({ cwd: '/res', binPath: '/res/node_modules/.bin/w', args: [], port: ${PORT} });
    const answer2 = await (await fetch(again.previewUrl + '?v=2')).text();
    const report2 = await second.dispose();
    const fresh = await open();
    try {
      const disk = await read(fresh, ['/res/out/a1.txt', '/res/out/b1.txt', '/res/out/a2.txt', '/res/out/b2.txt']);
      return { answer, report, answer2, report2, disk };
    } finally {
      void fresh.dispose();
    }
    `,
  );
  expect(observed).toEqual({
    answer: 'written 1',
    report: { unflushedWrites: false },
    answer2: 'written 2',
    report2: { unflushedWrites: false },
    disk: {
      '/res/out/a1.txt': 'A1',
      '/res/out/b1.txt': 'B1',
      '/res/out/a2.txt': 'A2',
      '/res/out/b2.txt': 'B2',
    },
  });
});

test('a resident write whose fsyncSync returned survives dispose() at once', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // ADR-0682: fsyncSync answers at once; its bytes go in the next spaced batch.
  const cli = writer(`fs.writeFileSync('/res/out/first.txt', 'first' + v);
  const fd = fs.openSync('/res/out/synced.txt', 'w');
  fs.writeSync(fd, 'synced' + v);
  fs.fsyncSync(fd);
  fs.closeSync(fd);`);
  const observed = await inPage(
    page,
    'kit-dispose-fsync',
    cli,
    `
    const resident = await start();
    const answer = await (await fetch(resident.previewUrl + '?v=1')).text();
    const report = await sandbox.dispose();
    const fresh = await open();
    try {
      return { answer, report, disk: await read(fresh, ['/res/out/first.txt', '/res/out/synced.txt']) };
    } finally {
      void fresh.dispose();
    }
    `,
  );
  expect(observed).toEqual({
    answer: 'written 1',
    report: { unflushedWrites: false },
    disk: { '/res/out/first.txt': 'first1', '/res/out/synced.txt': 'synced1' },
  });
});

test('runtime.writeFile, then dispose() at once, not awaited: the next opening reads it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage(
    page,
    'kit-dispose-write-file',
    listen,
    `
    sandbox.runtime.writeFile('/res/one.txt', 'one');
    sandbox.runtime.writeFile('/res/two.txt', 'two');
    void sandbox.dispose();
    const fresh = await open();
    try {
      return await read(fresh, ['/res/one.txt', '/res/two.txt']);
    } finally {
      void fresh.dispose();
    }
    `,
  );
  expect(observed).toEqual({ '/res/one.txt': 'one', '/res/two.txt': 'two' });
});

test('dispose() over a CPU-wedged Worker: let go at the liveness bound, unflushed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage<{
    report: unknown;
    ms: number;
    inFlight: unknown;
    reopened: boolean;
  }>(
    page,
    'kit-dispose-wedged',
    listen,
    `
    if (!(await sandbox.runtime.eval('1')).ok) throw new Error('program did not load');
    const spinning = sandbox.runtime.eval('while (true) {}');
    let inFlight = 'pending';
    spinning.then(() => { inFlight = 'resolved'; }, (error) => { inFlight = error.name + ': ' + error.message; });
    const disposing = sandbox.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const settledAtOnce = inFlight;
    const { value: report, ms } = await elapsed(disposing);
    const fresh = await open();
    const reopened = (await fresh.runtime.eval('1 + 1')).ok;
    void fresh.dispose();
    return { report, ms, inFlight: settledAtOnce, reopened };
    `,
  );
  expect(observed).toMatchObject({
    report: { unflushedWrites: true },
    inFlight: 'WorkerTerminated: Worker was disposed',
    reopened: true,
  });
  // A timer never fires early; the upper threshold sits ≥2× from the real reading.
  expect(observed.ms).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.ms).toBeLessThan(2.5 * RESTART_LIVENESS_TIMEOUT_MS);
});

test('dispose() while a project command owns the Worker: let go at once; the command fails as on main', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage<{ report: unknown; ms: number; outcome: unknown }>(
    page,
    'kit-dispose-command',
    listen,
    `
    const project = sandbox.project({ root: '/res' });
    await project.fs.writeFile('package.json', '{"name":"res","version":"1.0.0"}');
    let entered;
    const entrance = new Promise((resolve) => { entered = resolve; });
    const active = project.run('echo ENTERED && sleep 20');
    active.onOutput(({ chunk }) => { if (chunk.includes('ENTERED')) entered(); });
    await Promise.race([entrance, active.completion.then(() => { throw new Error('command never entered'); })]);
    const { value: report, ms } = await elapsed(sandbox.dispose());
    const { status, exitCode, effects, worker, error } = await active.completion;
    return { report, ms, outcome: { status, exitCode, effects, worker, error: error.name + ': ' + error.message } };
    `,
  );
  expect(observed).toMatchObject({
    report: { unflushedWrites: true },
    outcome: {
      status: 'failed',
      exitCode: null,
      effects: { applied: 'unknown', persistence: 'unknown' },
      worker: 'terminated',
      error: 'WorkerTerminated: Worker was disposed',
    },
  });
  // Busy is answered at once: no liveness wait.
  expect(observed.ms).toBeLessThan(RESTART_LIVENESS_TIMEOUT_MS);
});
