import { RESTART_LIVENESS_TIMEOUT_MS } from '../../packages/rifty/src/sandbox-restart.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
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
function inPage<T>(
  page: Page,
  namespace: string,
  cli: string,
  body: string,
  worker = 'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
): Promise<T> {
  return page.evaluate(
    async ({ root, namespace, cli, body, port, worker }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (extra: Record<string, unknown> = {}) =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: { workerUrl: `/@fs${root}/${worker}` },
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
    { root, namespace, cli, body, port: PORT, worker },
  ) as Promise<T>;
}

/** Slow storage from now: each native segment write waits `ms` on the host clock (the guest dies at
 * the stop, ADR-0697: its own loop or timers hold nothing). */
const holdSource = (ms: number) =>
  `${nativeReplicaProbeSource}\nobserveNativeReplicaWrites(() => new Promise((r) => globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.scheduler.postTask(r, { delay: ${ms} })));`;
const hold = (ms: number) =>
  `if (!(await sandbox.runtime.eval(${JSON.stringify(holdSource(ms))})).ok) throw new Error('native boundary patch failed');`;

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

/** Runs `command` in a project at `/res` until its output holds `marker`, then disposes; the times
 * count from the dispose() call. The command's completion is the disposal's to end (no cycle: the
 * disposal never waits on it). `spin.js` prints from inside a loop that never yields: `TICK 2`
 * proves it is spinning when dispose() lands. */
const commandAtDispose = (command: string, marker: string) => `
    const project = sandbox.project({ root: '/res' });
    await project.fs.writeFile('package.json', '{"name":"res","version":"1.0.0"}');
    await project.fs.writeFile('spin.js', "let n = 0, next = Date.now(); for (;;) if (Date.now() >= next) { process.stdout.write('TICK ' + n++ + '\\\\n'); next += 100; }");
    await project.fs.writeFile('log.js', "const fs = require('node:fs'); (async () => { for (let n = 0; ; n += 1) { await fs.promises.appendFile('kept.txt', 'line ' + n + '\\\\n'); if (n === 200) console.log('TICK 200'); } })();");
    let entered;
    const entrance = new Promise((resolve) => { entered = resolve; });
    const active = project.run(${JSON.stringify(command)});
    let out = '';
    active.onOutput(({ chunk }) => { out += chunk; if (out.includes(${JSON.stringify(marker)})) entered(); });
    await Promise.race([entrance, active.completion.then(() => { throw new Error('command never entered'); })]);
    const called = performance.now();
    let disposedMs = -1;
    let completedMs = -1;
    const disposing = sandbox.dispose().then((report) => { disposedMs = performance.now() - called; return report; });
    const completing = active.completion.then((done) => { completedMs = performance.now() - called; return done; });
    const report = await disposing;
    const { status, exitCode, effects, worker, error } = await completing;
    const next = await open();
    const disk = await read(next, ['/res/kept.txt']);
    await next.dispose();
    return { report, disk, disposedMs, completedMs, outcome: { status, exitCode, effects, worker, error: error.name + ': ' + error.message } };
    `;
type CommandAtDispose = {
  report: unknown;
  disk: Record<string, string>;
  disposedMs: number;
  completedMs: number;
  outcome: unknown;
};
const failedAsOnMain = {
  status: 'failed',
  exitCode: null,
  effects: { applied: 'unknown', persistence: 'unknown' },
  worker: 'terminated',
  error: 'WorkerTerminated: Worker was disposed',
};

test('dispose() while a project command waits on I/O: its file is kept; the command fails as on main, at the termination', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage<CommandAtDispose>(
    page,
    'kit-dispose-command',
    listen,
    commandAtDispose('echo kept > kept.txt && echo ENTERED && sleep 20', 'ENTERED'),
  );
  expect(observed).toMatchObject({
    report: { unflushedWrites: true },
    outcome: failedAsOnMain,
    disk: { '/res/kept.txt': 'kept\n' },
  });
  // A command does not refuse fs: the flush is asked and answered, the command not waited for.
  expect(observed.disposedMs).toBeLessThan(RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.completedMs).toBeGreaterThanOrEqual(observed.disposedMs);
});

test('dispose() while a project command writes without a pause: the wait does not follow its writes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage<CommandAtDispose>(
    page,
    'kit-dispose-command-writes',
    listen,
    commandAtDispose('node log.js', 'TICK 200'),
  );
  expect(observed).toMatchObject({ report: { unflushedWrites: true }, outcome: failedAsOnMain });
  expect(observed.disk['/res/kept.txt']).toContain('line 199\n');
  expect(observed.disposedMs).toBeLessThan(RESTART_LIVENESS_TIMEOUT_MS);
});

test('dispose() while a project command holds the CPU: let go at the liveness bound; the command fails as on main, at the termination', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage<CommandAtDispose>(
    page,
    'kit-dispose-command-cpu',
    listen,
    commandAtDispose('node spin.js', 'TICK 2'),
  );
  expect(observed).toMatchObject({ report: { unflushedWrites: true }, outcome: failedAsOnMain });
  // The spinning child holds the probe's answer: let go at the bound (1000.5 ms measured), never
  // waiting on the command. A timer never fires early; the upper threshold sits ≥2× from the reading.
  expect(observed.disposedMs).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.disposedMs).toBeLessThan(2.5 * RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.completedMs).toBeGreaterThanOrEqual(observed.disposedMs);
});

test('a flush slower than the next opening: that opening answers occupied; once disposed, it opens with every write', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // Each native segment write waits 2.5 s: the Worker, so the namespace, is held until the
  // disposal resolves (2.50–2.51 s measured) and beyond (ADR-0428).
  const startupTimeoutMs = 1_000;
  const cli = `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
require('node:http').createServer((q, s) => {
  for (let i = 0; i < 20; i++) fs.writeFileSync('/res/out/f' + i + '.txt', 'F' + i);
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
    ${hold(4500)}
    await (await fetch(resident.previewUrl)).text();
    const t0 = performance.now();
    let disposedMs = -1;
    const disposing = sandbox.dispose(); // not awaited
    void disposing.then(() => { disposedMs = performance.now() - t0; });
    const early = await open({ startupTimeoutMs: ${startupTimeoutMs} }).then(
      (opened) => { void opened.dispose(); return 'opened'; },
      (error) => sdk.sandboxErrorKind(error) ?? error.name + ': ' + error.message,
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
    report: { unflushedWrites: false },
    disk: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/res/out/f${i}.txt`, `F${i}`])),
  });
  // What the README names: occupied, or the handshake timeout while the flushing Worker holds it.
  expect(observed.early).toMatch(/^(occupied$|NotImplementedError: .*handshake)/);
  // The opening's own deadline sits ≥2× below how long the old Worker really lived.
  expect(observed.disposedMs).toBeGreaterThanOrEqual(2 * startupTimeoutMs);
});

/** A project command's program: it says each word back, and writes at `write`. */
const writesAtACue = `const fs = require('node:fs');
const page = new BroadcastChannel('cut');
page.onmessage = ({ data }) => {
  if (data === 'write') {
    fs.writeFileSync('a1.txt', 'A1');
    fs.writeFileSync('b1.txt', 'B1');
  }
  page.postMessage(data);
};
page.postMessage('up');`;

// Beside a project command, the one program a stop leaves alive (ADR-0697). `true`: its effects are never
// vouched for; what it wrote is on disk all the same.
test('dispose() cuts a restart whose flush was asked before a command wrote: the write is kept', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await inPage(
    page,
    'kit-dispose-cuts-restart',
    writesAtACue,
    `
    const cue = new BroadcastChannel('cut');
    const heard = (word) => new Promise((resolve) => { cue.onmessage = ({ data }) => data === word && resolve(data); });
    const told = (word) => { const back = heard(word); cue.postMessage(word); return back; };
    const up = heard('up');
    sandbox.project({ root: '/cmd' }).run('node /res/node_modules/w/cli.js');
    await up;
    const disk = new BroadcastChannel('disk:cut');
    await new Promise((held) => { disk.onmessage = held; disk.postMessage('hold'); });
    sandbox.runtime.writeFile('/cmd/one.txt', 'one');
    const restarting = sandbox.restart({ preview: { src: '' } }).catch((error) => error.message);
    // By these answers the restart has asked for its flush, which waits for the disk.
    for (const n of [1, 2, 3]) await told('turn ' + n);
    const wrote = await told('write');
    const disposing = sandbox.dispose();
    disk.postMessage('release');
    const report = await disposing;
    const cut = await restarting;
    const fresh = await open();
    try {
      return { wrote, cut, report, disk: await read(fresh, ['/cmd/one.txt', '/cmd/a1.txt', '/cmd/b1.txt']) };
    } finally {
      void fresh.dispose();
    }
    `,
    'tests/no-coi/fixtures/sdk-held-disk-worker.ts?disk=cut',
  );
  expect(observed).toEqual({
    wrote: 'write',
    cut: 'Sandbox was disposed during restart',
    report: { unflushedWrites: true },
    disk: { '/cmd/one.txt': 'one', '/cmd/a1.txt': 'A1', '/cmd/b1.txt': 'B1' },
  });
});

// ADR-0697: the old resident dies at the stop, before the wait: within it, it answers no other realm
// of the origin and its port is free; after the await only restart()'s relaunched one answers.
const recorder = `const boot = String(Math.random());
require('node:http').createServer((q, s) => {
  require('node:fs').writeFileSync('/res/seen' + q.url.replaceAll('/', '-'), q.url);
  s.end('served ' + q.url + ' ' + boot);
}).listen(${PORT});`;
const afterWait = {
  dispose: { fetched: 'failed', bound: 'bound' },
  stopResident: { fetched: 'failed', bound: 'bound' },
  restart: { fetched: 'served /after', bound: 'EADDRINUSE', by: 'relaunched' },
};
for (const caller of ['dispose', 'stopResident', 'restart'] as const)
  test(`${caller}() wait: the old resident answers no other realm and its port is free, within the wait and after it`, async ({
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
        const { fetched, bound } = JSON.parse(out.slice(from).join(''));
        const [served, url, by] = fetched.split(' ');
        return by === undefined ? { fetched, bound } : { fetched: served + ' ' + url, bound, by };
      };
      const before = await probe('before');
      // The flush of this write waits for the disk until the probe is over.
      const disk = new BroadcastChannel('disk:${caller}');
      await new Promise((held) => { disk.onmessage = held; disk.postMessage('hold'); });
      sandbox.runtime.writeFile('/res/one.txt', 'one');
      const waiting = ${caller === 'restart' ? "sandbox.restart({ preview: { src: '' } })" : `sandbox.${caller}()`};
      let settled = false;
      void waiting.finally(() => { settled = true; });
      const during = await probe('during');
      const inWait = !settled; // answered within the wait
      disk.postMessage('release');
      await waiting;
      const after = await probe('after');
      void client.dispose();
      const who = (r) => r.by === undefined ? r : { ...r, by: r.by === before.by ? 'old' : 'relaunched' };
      return { before: who(before), during: who(during), inWait, after: who(after) };
      `,
      `tests/no-coi/fixtures/sdk-held-disk-worker.ts?disk=${caller}`,
    );
    expect(observed).toEqual({
      before: { fetched: 'served /before', bound: 'EADDRINUSE', by: 'old' },
      during: { fetched: 'failed', bound: 'bound' },
      inWait: true,
      after: afterWait[caller],
    });
  });
