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
    const called = performance.now();
    const disposing = sandbox.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const settledAtOnce = inFlight;
    const report = await disposing;
    const ms = performance.now() - called;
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

test('a flush slower than the next opening: that opening answers occupied; once disposed, it opens with every write', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // The guest holds its loop in 800 ms turns (the probe still answers within the liveness bound):
  // each step of the flush waits a turn. The Worker, so the namespace, is held until the disposal
  // resolves (2.4–3.3 s measured) and beyond (ADR-0428).
  const startupTimeoutMs = 1_000;
  const cli = `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
require('node:http').createServer((q, s) => {
  for (let i = 0; i < 20; i++) fs.writeFileSync('/res/out/f' + i + '.txt', 'F' + i);
  setInterval(() => { const end = Date.now() + 800; while (Date.now() < end); }, 0);
  s.end('ok');
}).listen(${PORT});`;
  const observed = await inPage<{
    early: unknown;
    report: unknown;
    disposedMs: number;
    disk: Record<string, string>;
  }>(
    page,
    'kit-dispose-slow-flush',
    cli,
    `
    const resident = await start();
    await (await fetch(resident.previewUrl)).text();
    const t0 = performance.now();
    let disposedMs = -1;
    const disposing = sandbox.dispose(); // not awaited
    void disposing.then(() => { disposedMs = performance.now() - t0; });
    const early = await open({ startupTimeoutMs: ${startupTimeoutMs} }).then(
      (opened) => { void opened.dispose(); return 'opened'; },
      (error) => sdk.sandboxErrorKind(error),
    );
    const report = await disposing;
    const fresh = await open();
    try {
      const paths = Array.from({ length: 20 }, (_, i) => '/res/out/f' + i + '.txt');
      return { early, report, disposedMs, disk: await read(fresh, paths) };
    } finally {
      void fresh.dispose();
    }
    `,
  );
  expect(observed).toMatchObject({
    early: 'occupied',
    report: { unflushedWrites: false },
    disk: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/res/out/f${i}.txt`, `F${i}`])),
  });
  // The opening's own deadline sits ≥2× below how long the old Worker really lived.
  expect(observed.disposedMs).toBeGreaterThanOrEqual(2 * startupTimeoutMs);
});

// Declared (manager 2026-12-27; backlog flush-wait-serves-sibling-realms): until the wait ends the
// page sends nothing new, but the guest's servers still answer the origin's other realms and keep
// their ports; after the await they do neither. The fix flips `during` for every caller.
const recorder = `require('node:http').createServer((q, s) => {
  require('node:fs').writeFileSync('/res/seen' + q.url.replaceAll('/', '-'), q.url);
  s.end('served ' + q.url);
}).listen(${PORT});`;
for (const caller of ['dispose', 'stopResident'] as const)
  test(`${caller}() wait: the resident still answers another realm and holds its port; after the await neither`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage(
      page,
      `kit-sibling-${caller}`,
      recorder,
      `
      await start();
      const client = await open({ storage: { namespace: 'kit-sibling-client-${caller}', persistence: 'required' } });
      const out = [];
      client.runtime.on((event) => { if (event.type === 'stdout') out.push(event.chunk); });
      // Another realm of the origin: fetch the resident's port, then try to bind it.
      const probe = async (path) => {
        const from = out.length;
        const result = await client.runtime.eval(\`
          let fetched, bound;
          try { fetched = await (await fetch('http://127.0.0.1:${PORT}/\${path}')).text(); } catch { fetched = 'failed'; }
          try {
            await new Promise((resolve, reject) => {
              const server = require('node:http').createServer();
              server.once('error', reject);
              server.listen(${PORT}, () => server.close(resolve));
            });
            bound = 'bound';
          } catch (error) { bound = error.code; }
          console.log(JSON.stringify({ fetched, bound }));\`);
        if (!result.ok) throw new Error(result.error.message);
        return JSON.parse(out.slice(from).join(''));
      };
      const before = await probe('before');
      // Two writes < 100 ms apart: the flush waits for the spaced batch (ADR-0643), the window is open.
      sandbox.runtime.writeFile('/res/one.txt', 'one');
      sandbox.runtime.writeFile('/res/two.txt', 'two');
      const waiting = sandbox.${caller}();
      const during = await probe('during'); // sent within the wait: the old Worker answers it
      await waiting;
      const after = await probe('after');
      void client.dispose();
      return { before, during, after };
      `,
    );
    expect(observed).toEqual({
      before: { fetched: 'served /before', bound: 'EADDRINUSE' },
      during: { fetched: 'served /during', bound: 'EADDRINUSE' },
      after: { fetched: 'failed', bound: 'bound' },
    });
  });
