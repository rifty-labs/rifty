import {
  RESTART_FLUSH_TIMEOUT_MS,
  RESTART_LIVENESS_TIMEOUT_MS,
} from '../../packages/rifty/src/sandbox-restart.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// restart() waits, bounded, for the old Worker's writes to reach real OPFS (page clock real here).
const root = process.cwd().replaceAll('\\', '/');

/** Opens a required-OPFS sandbox in `namespace`, runs `body` with it, disposes it. */
function withSandbox<T, A>(
  page: Page,
  namespace: string,
  arg: A,
  body: string,
  worker = 'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
): Promise<T> {
  return page.evaluate(
    async ({ root, namespace, arg, body, worker }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await sdk.createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { namespace, persistence: 'required' },
        toolchain: {
          workerUrl: `/@fs${root}/${worker}`,
        },
      });
      // When the old Worker is let go: restart emits `exit` (reset) right before its dispose.
      const exits: number[] = [];
      sandbox.runtime.on((event: { type: string }) => {
        if (event.type === 'exit') exits.push(performance.now());
      });
      const restart = async () => {
        const start = performance.now();
        const report = await sandbox.restart({ preview: { src: '' } });
        const exit = exits.find((at) => at >= start);
        if (exit === undefined) throw new Error('restart emitted no exit');
        return { report, disposedAfterMs: exit - start };
      };
      try {
        return await new Function('sandbox', 'restart', 'arg', `return (async () => {${body}})()`)(
          sandbox,
          restart,
          arg,
        );
      } finally {
        sandbox.dispose();
      }
    },
    { root, namespace, arg, body, worker },
  ) as Promise<T>;
}

test('restart keeps writes no barrier covers, twice in a row', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const value = await withSandbox(
    page,
    'kit-restart-flush',
    null,
    `
    // runtime.writeFile sends no flush; restart is called in the same tick.
    sandbox.runtime.writeFile('/unbarriered/a.txt', 'first');
    const first = (await restart()).report;
    sandbox.runtime.writeFile('/unbarriered/b.txt', 'second');
    const second = (await restart()).report;
    const read = (path) => sandbox.fs.readFile(path, 'utf8').catch((error) => error.code);
    return { first, second, a: await read('/unbarriered/a.txt'), b: await read('/unbarriered/b.txt') };
    `,
  );
  expect(value).toEqual({
    first: { unflushedWrites: false, resident: null },
    second: { unflushedWrites: false, resident: null },
    a: 'first',
    b: 'second',
  });
});

test('a CPU-wedged Worker is let go at the liveness bound, unflushed', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const value = await withSandbox<
    { report: unknown; disposedAfterMs: number; after: unknown; file: string },
    null
  >(
    page,
    'kit-restart-wedged-worker',
    null,
    `
    if (!(await sandbox.runtime.eval('1')).ok) throw new Error('program did not load');
    void sandbox.runtime.eval('while (true) {}').catch(() => {});
    const { report, disposedAfterMs } = await restart();
    const after = await sandbox.runtime.eval('1 + 1');
    await sandbox.fs.writeFile('/after/ok.txt', 'ok');
    return { report, disposedAfterMs, after: after.ok, file: await sandbox.fs.readFile('/after/ok.txt', 'utf8') };
    `,
  );
  expect(value).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    after: true,
    file: 'ok',
  });
  // A timer never fires early; the upper threshold sits ≥2× from the real reading.
  expect(value.disposedAfterMs).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  expect(value.disposedAfterMs).toBeLessThan(2.5 * RESTART_LIVENESS_TIMEOUT_MS);
});

test('a wedged OPFS write is let go at the storage bound, unflushed and not kept', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const value = await withSandbox<
    {
      report: unknown;
      disposedAfterMs: number;
      probeLateMs: number;
      wedged: string;
      after: string;
    },
    string
  >(
    page,
    'kit-restart-wedged-opfs',
    nativeReplicaProbeSource,
    `
    // Native OPFS boundary: the segment write carrying this path never settles. The realm then
    // spins (after the probe answered; on the host clock: the guest's timers die at the stop,
    // ADR-0697), so the vfs's own 30 s report timer cannot answer the flush: only the page-side
    // total lets the Worker go.
    const patched = await sandbox.runtime.eval(arg + "\\nobserveNativeReplicaWrites(records => { if (!records.some(r => r.path === '/wedge/a.txt')) return; globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.scheduler.postTask(() => { while (true) {} }, { delay: ${RESTART_LIVENESS_TIMEOUT_MS * 1.5} }); return new Promise(() => {}); });");
    if (!patched.ok) throw new Error('native boundary patch failed');
    // The probe answers late (behind this CPU turn) but live: the total still counts from the call.
    const busy = sandbox.runtime.eval('const t = Date.now(); while (Date.now() - t < ${0.7 * RESTART_LIVENESS_TIMEOUT_MS}) {}').then(() => performance.now());
    sandbox.runtime.writeFile('/wedge/a.txt', 'wedged');
    const called = performance.now();
    const { report, disposedAfterMs } = await restart();
    const probeLateMs = (await busy) - called;
    const wedged = await sandbox.fs.readFile('/wedge/a.txt', 'utf8').catch((error) => error.code);
    await sandbox.fs.writeFile('/after/ok.txt', 'ok');
    return { report, disposedAfterMs, probeLateMs, wedged, after: await sandbox.fs.readFile('/after/ok.txt', 'utf8') };
    `,
  );
  expect(value).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    wedged: 'ENOENT',
    after: 'ok',
  });
  // The probe's answer follows the busy eval's: a total counted from it lands past this bound
  // by half the delay, as the shipped release stays half the delay under it.
  expect(value.probeLateMs).toBeGreaterThanOrEqual(0.35 * RESTART_LIVENESS_TIMEOUT_MS);
  expect(value.disposedAfterMs).toBeGreaterThanOrEqual(RESTART_FLUSH_TIMEOUT_MS);
  expect(value.disposedAfterMs).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS + value.probeLateMs / 2);
});

test('restart while a command runs: what it wrote is saved first, and reported unflushed', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const value = await withSandbox<
    { report: unknown; disposedAfterMs: number; settled: boolean; written: string; next: unknown },
    null
  >(
    page,
    'kit-restart-command',
    null,
    `
    const project = sandbox.project({ root: '/cmd' });
    await project.fs.writeFile('package.json', '{"name":"cmd","version":"1.0.0"}');
    let entered;
    const entrance = new Promise((resolve) => { entered = resolve; });
    const active = project.run('echo written > out.txt && echo ENTERED && sleep 20');
    active.onOutput(({ chunk }) => { if (chunk.includes('ENTERED')) entered(); });
    await Promise.race([entrance, active.completion.then(() => { throw new Error('command never entered'); })]);
    const { report, disposedAfterMs } = await restart();
    const settled = await active.completion.then(() => true);
    const written = await project.fs.readFile('out.txt', 'utf8');
    const next = await project.run('echo after').completion;
    return { report, disposedAfterMs, settled, written, next: { status: next.status, stdout: next.stdout, error: next.error === undefined ? undefined : String(next.error) } };
    `,
  );
  expect(value).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    settled: true,
    written: 'written\n',
    next: { status: 'exited', stdout: 'after\n' },
  });
  // The Worker answers: no liveness wait.
  expect(value.disposedAfterMs).toBeLessThan(RESTART_LIVENESS_TIMEOUT_MS);
});

// Beside a command the stop kills nothing: what else runs writes past the flush. Counted at the call, a
// command makes the report `true`, also one over before the flush, everything on disk (declared, README).
for (const writer of [true, false])
  test(`restart as a command ends during its flush, ${writer ? 'an eval writing on' : 'nothing else running'}: reported unflushed`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const value = await withSandbox<
      { report: unknown; status: string; seen: number; saved: number; made: boolean; more: string },
      string
    >(
      page,
      `kit-restart-command-ends-${writer ? 'writer' : 'alone'}`,
      nativeReplicaProbeSource,
      `
      let seen = 0;
      sandbox.runtime.on((event) => {
        if (event.type === 'stdout') for (const [, n] of event.chunk.matchAll(/W (\\d+)/g)) seen = Number(n);
      });
      const held = await sandbox.runtime.eval(arg + "\\nobserveNativeReplicaWrites(() => new Promise((r) => globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.scheduler.postTask(r, { delay: 2000 })));");
      if (!held.ok) throw new Error('native boundary patch failed');
      if (${writer}) {
        const writing = await sandbox.runtime.eval("const fs = require('node:fs'); let n = 0; new BroadcastChannel('write').onmessage = () => setInterval(() => { fs.writeFileSync('/n.txt', String(++n)); console.log('W ' + n); }, 10); 1");
        if (!writing.ok) throw new Error('no writer');
      }
      const project = sandbox.project({ root: '/cmd' });
      await project.fs.writeFile('package.json', '{"name":"cmd","version":"1.0.0"}');
      const active = project.run('mkdir made && echo ENTERED');
      await new Promise((entered) => active.onOutput(({ chunk }) => { if (chunk.includes('ENTERED')) entered(); }));
      const status = active.completion.then((outcome) => outcome.status);
      // The command is done but for its own flush: one disk op, held 2 s. What comes now waits for the
      // next segment, and the restart's flush with it: the command's outcome comes first.
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (${writer}) {
        new BroadcastChannel('write').postMessage('now');
        while (seen === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      sandbox.runtime.writeFile('/more.txt', 'more');
      const { report } = await restart();
      const saved = await sandbox.fs.readFile('/n.txt', 'utf8').then(Number, () => 0);
      return { report, status: await status, seen, saved, made: (await project.fs.stat('made')).isDirectory, more: await sandbox.fs.readFile('/more.txt', 'utf8') };
      `,
    );
    console.log(`a command ends during the flush: ${JSON.stringify(value)}`);
    expect(value).toMatchObject({
      report: { unflushedWrites: true, resident: null },
      status: 'exited', // before the Worker went
      made: true,
      more: 'more',
    });
    // What the report is for: the writer's last writes are not there.
    if (writer) expect(value.saved).toBeLessThan(value.seen);
  });

test('restart right after a project file write: the write is told done, and nothing is reported lost', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const value = await withSandbox(
    page,
    'kit-restart-project-write',
    null,
    `
    const project = sandbox.project({ root: '/app' });
    const rounds = [];
    for (const n of [1, 2, 3, 4, 5]) {
      const writing = project.fs.writeFile('a.txt', 'kept ' + n).then(() => 'done', (error) => error.name);
      const { report } = await restart();
      rounds.push([await writing, report.unflushedWrites, await project.fs.readFile('a.txt', 'utf8').catch((error) => error.code)]);
    }
    return rounds;
    `,
  );
  expect(value).toEqual([1, 2, 3, 4, 5].map((n) => ['done', false, `kept ${n}`]));
});

// Beside a command nothing dies and the store is not sealed (ADR-0697): the Worker's own end alone frees it.
// `true` there: a command's effects are never vouched for.
for (const [beside, begin, unflushedWrites] of [
  ['', '', false],
  [
    ' beside a command',
    `const active = sandbox.project({ root: '/cmd' }).run('echo ENTERED && sleep 20');
    await new Promise((entered) => active.onOutput(({ chunk }) => { if (chunk.includes('ENTERED')) entered(); }));`,
    true,
  ],
] as const)
  test(`restart${beside} finds the storage free while the browser still runs the old Worker`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const value = await withSandbox<
      { report: unknown; phases: string[]; file: string; answered: string[] },
      null
    >(
      page,
      `kit-restart-old-thread${beside.replaceAll(' ', '-')}`,
      null,
      `
    const old = new BroadcastChannel('old-thread');
    const answered = [];
    old.onmessage = ({ data }) => answered.push(data);
    const phases = [];
    sandbox.runtime.on((event) => {
      if (event.type === 'progress') phases.push(event.phase);
      if (event.type !== 'exit') return;
      // Right before terminate(): the page's turn lasts until the old Worker, if it still runs, is busy.
      old.postMessage(null);
      const from = performance.now();
      while (performance.now() - from < 300);
    });
    ${begin}
    sandbox.runtime.writeFile('/kept/a.txt', 'kept');
    const { report } = await restart();
    return { report, phases, file: await sandbox.fs.readFile('/kept/a.txt', 'utf8'), answered };
    `,
      'tests/no-coi/fixtures/sdk-busy-thread-worker.ts',
    );
    expect(value).toEqual({
      report: { unflushedWrites, resident: null },
      phases: ['worker-spawned', 'storage-admitted', 'toolchain-ready'],
      file: 'kept',
      answered: [], // the old Worker took no turn after its answer
    });
  });
