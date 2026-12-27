import { RESTART_LIVENESS_TIMEOUT_MS } from '../../packages/rifty/src/sandbox-restart.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// stopResident() waits, bounded, for the old Worker's writes to reach real OPFS; a runBin retirement
// keeps them without a wait (the realm flushed before answering; coverage, green on main too). A
// second sandbox in the namespace reads them back from disk (page clock real here).
const root = process.cwd().replaceAll('\\', '/');
const PORT = 5193;

/**
 * Opens a required-OPFS sandbox in `namespace` with a resident bin at `/res` whose `cli.js` is
 * `cli`, runs `body`, disposes it, then reads `paths` through a second sandbox in the namespace.
 */
function withResident<T>(
  page: Page,
  namespace: string,
  cli: string,
  body: string,
  paths: readonly string[],
): Promise<{ value: T; disk: Record<string, string> }> {
  return page.evaluate(
    async ({ root, namespace, cli, body, paths, port }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = () =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
      const sandbox = await open();
      // When the old Worker is let go: a replacement emits `exit` (reset) right before its dispose.
      const exits: number[] = [];
      sandbox.runtime.on((event: { type: string }) => {
        if (event.type === 'exit') exits.push(performance.now());
      });
      const timed = async (replace: () => Promise<unknown>) => {
        const start = performance.now();
        const report = await replace();
        const exit = exits.find((at) => at >= start);
        if (exit === undefined) throw new Error('the replacement emitted no exit');
        return { report, disposedAfterMs: exit - start };
      };
      await sandbox.fs.writeFile(
        '/res/node_modules/w/package.json',
        '{"name":"w","type":"commonjs"}',
      );
      await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
      const binPath = '/res/node_modules/.bin/w';
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../w/cli.js');\n");
      const start = () => sandbox.toolchain.startBin({ cwd: '/res', binPath, args: [], port });
      let value: unknown;
      try {
        const run = new Function(
          'sandbox',
          'start',
          'timed',
          'binPath',
          `return (async () => {${body}})()`,
        );
        value = await run(sandbox, start, timed, binPath);
      } finally {
        sandbox.dispose();
      }
      const fresh = await open();
      try {
        const disk: Record<string, string> = {};
        for (const path of paths)
          disk[path] = await fresh.fs
            .readFile(path, 'utf8')
            .catch((error: { code?: string }) => String(error.code));
        return { value, disk };
      } finally {
        fresh.dispose();
      }
    },
    { root, namespace, cli, body, paths, port: PORT },
  ) as Promise<{ value: T; disk: Record<string, string> }>;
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
// The answer is fetched, then stopResident() at once: the bin made the writes a moment before.

test('a running resident bin wrote; stopResident() at once keeps it on disk, twice in a row', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // Two writes: the second follows the first admission by < 100 ms, so the replica spaces it (ADR-0643).
  // One file pair per round: the first round's must be on disk too, not overwritten by the second.
  const cli = writer(`fs.writeFileSync('/res/out/a' + v + '.txt', 'A' + v);
  fs.writeFileSync('/res/out/b' + v + '.txt', 'B' + v);`);
  const observed = await withResident(
    page,
    'kit-stop-resident-plain',
    cli,
    `
    const round = async (v) => {
      const resident = await start();
      const answer = await (await fetch(resident.previewUrl + '?v=' + v)).text();
      return { answer, report: await sandbox.stopResident() };
    };
    return [await round(1), await round(2)];
    `,
    ['/res/out/a1.txt', '/res/out/b1.txt', '/res/out/a2.txt', '/res/out/b2.txt'],
  );
  const report = { unflushedWrites: false, resident: null };
  expect(observed).toEqual({
    value: [
      { answer: 'written 1', report },
      { answer: 'written 2', report },
    ],
    disk: {
      '/res/out/a1.txt': 'A1',
      '/res/out/b1.txt': 'B1',
      '/res/out/a2.txt': 'A2',
      '/res/out/b2.txt': 'B2',
    },
  });
});

test('a resident bin write whose fsyncSync returned survives stopResident() at once', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // ADR-0682: fsyncSync answers at once; its bytes go in the next spaced batch.
  const cli = writer(`fs.writeFileSync('/res/out/first.txt', 'first' + v);
  const fd = fs.openSync('/res/out/synced.txt', 'w');
  fs.writeSync(fd, 'synced' + v);
  fs.fsyncSync(fd);
  fs.closeSync(fd);`);
  const observed = await withResident(
    page,
    'kit-stop-resident-fsync',
    cli,
    `
    const resident = await start();
    const answer = await (await fetch(resident.previewUrl + '?v=1')).text();
    return { answer, report: await sandbox.stopResident() };
    `,
    ['/res/out/first.txt', '/res/out/synced.txt'],
  );
  expect(observed).toEqual({
    value: { answer: 'written 1', report: { unflushedWrites: false, resident: null } },
    disk: { '/res/out/first.txt': 'first1', '/res/out/synced.txt': 'synced1' },
  });
});

test('runBin that retires its realm keeps what the bin wrote', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // A non-configurable guest global retires the realm after the bin (ADR-0581): the runBin
  // stop callback replaces the Worker.
  const cli = `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
fs.writeFileSync('/res/out/a.txt', 'A');
fs.writeFileSync('/res/out/b.txt', 'B');
Object.defineProperty(globalThis, Symbol.for('rifty-retire-probe'), { value: 1 });`;
  const observed = await withResident<{ result: unknown; replaced: boolean }>(
    page,
    'kit-stop-resident-run-bin',
    cli,
    `
    let resets = 0;
    sandbox.runtime.on((event) => { if (event.type === 'exit' && event.reason === 'reset') resets += 1; });
    const result = await sandbox.toolchain.runBin({ cwd: '/res', binPath, args: [] });
    return { result, replaced: resets === 1 };
    `,
    ['/res/out/a.txt', '/res/out/b.txt'],
  );
  expect(observed).toEqual({
    value: { result: { exitCode: 0 }, replaced: true },
    disk: { '/res/out/a.txt': 'A', '/res/out/b.txt': 'B' },
  });
});

test('stopResident() over a CPU-wedged Worker: let go at the liveness bound, unflushed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await withResident<{ report: unknown; disposedAfterMs: number; after: boolean }>(
    page,
    'kit-stop-resident-wedged',
    listen,
    `
    await start();
    if (!(await sandbox.runtime.eval('1')).ok) throw new Error('program did not load');
    void sandbox.runtime.eval('while (true) {}').catch(() => {});
    const { report, disposedAfterMs } = await timed(() => sandbox.stopResident());
    const after = (await sandbox.runtime.eval('1 + 1')).ok;
    return { report, disposedAfterMs, after };
    `,
    [],
  );
  expect(observed.value).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    after: true,
  });
  // A timer never fires early; the upper threshold sits ≥2× from the real reading.
  expect(observed.value.disposedAfterMs).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.value.disposedAfterMs).toBeLessThan(2.5 * RESTART_LIVENESS_TIMEOUT_MS);
});

test('stopResident() while a project command owns the Worker: let go at once, unflushed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await withResident<{
    report: unknown;
    disposedAfterMs: number;
    settled: boolean;
  }>(
    page,
    'kit-stop-resident-command',
    listen,
    `
    // Project methods refuse beside a resident: this realm has none (stopResident() still replaces).
    const project = sandbox.project({ root: '/res' });
    await project.fs.writeFile('package.json', '{"name":"res","version":"1.0.0"}');
    let entered;
    const entrance = new Promise((resolve) => { entered = resolve; });
    const active = project.run('echo ENTERED && sleep 20');
    active.onOutput(({ chunk }) => { if (chunk.includes('ENTERED')) entered(); });
    await Promise.race([entrance, active.completion.then(() => { throw new Error('command never entered'); })]);
    const { report, disposedAfterMs } = await timed(() => sandbox.stopResident());
    const settled = await active.completion.then(() => true);
    return { report, disposedAfterMs, settled };
    `,
    [],
  );
  expect(observed.value).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    settled: true,
  });
  // Busy is answered at once: no liveness wait.
  expect(observed.value.disposedAfterMs).toBeLessThan(RESTART_LIVENESS_TIMEOUT_MS);
});
