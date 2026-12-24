import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type Page, type Worker, expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  execLineOutcome,
  execLineUntil,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import {
  BLOCKED_PARENT,
  BUSY_PARENT,
  THREAD_ENDS,
  THREAD_ENDS_KILLER,
  THREAD_HOLDS,
  THREAD_REFUSED,
  THREAD_STARTS_LATE,
} from './fixtures/worker-thread-host-programs.ts';

// `worker_threads` Workers are the host's (ADR-0647), so the host must end every one of them: each
// way a thread or its process ends, counted over the page's real Workers.

const THREADS = 200;

const MANY = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
if (!isMainThread) {
  parentPort.once('message', (how) => { if (how === 'exit') process.exit(3); });
  parentPort.postMessage('up');
} else {
  const codes = {};
  const one = (i) => new Promise((done) => {
    const thread = new Worker(__filename);
    thread.on('exit', (code) => { codes[code] = (codes[code] ?? 0) + 1; done(); });
    thread.on('message', () => {
      if (i % 3 === 0) thread.terminate();
      else thread.postMessage(i % 3 === 1 ? 'exit' : 'return');
    });
  });
  let next = 0;
  const lane = async () => { while (next < ${THREADS}) await one(next++); };
  Promise.all(Array.from({ length: 8 }, lane)).then(() => console.log(JSON.stringify(codes)));
}
`;

// Threads that never end: idle, spinning, with a thread of their own, and one still starting.
const LIVE = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const start = (role) => new Worker(__filename, { workerData: role });
if (!isMainThread) {
  if (workerData === 'parent') start('idle').on('message', () => parentPort.postMessage('up'));
  else parentPort.postMessage('up');
  if (workerData === 'spin') for (;;);
  setInterval(() => {}, 1e6);
} else {
  let up = 0;
  const threads = [];
  for (const role of ['idle', 'spin', 'parent']) threads.push(start(role).on('message', () => {
    if (++up < 3) return;
    start('idle');
    console.log('up');
    if (process.argv[2] === 'terminate') for (const thread of threads) thread.terminate();
    if (process.argv[2] !== 'throw' && process.argv[2]) process.exit(4);
    if (process.argv[2] === 'throw') throw new Error('boom');
  }));
}
`;

const SERVER = {
  '/data.txt': 'data',
  '/print.cjs': "process.stdout.write(require('node:fs').readFileSync('data.txt', 'utf8'));",
  '/thread.cjs': `const { Worker, parentPort, workerData } = require('node:worker_threads');
const seen = {
  file: __filename.slice(process.cwd().length),
  read: require('node:fs').readFileSync('data.txt', 'utf8'),
  command: require('node:child_process').execSync('node print.cjs').toString(),
};
if (workerData === 'inner') parentPort.postMessage(seen);
else new Worker('./thread.cjs', { workerData: 'inner' })
  .on('message', (inner) => parentPort.postMessage({ ...seen, inner }));
`,
  '/server.cjs': `const { Worker } = require('node:worker_threads');
new Worker('./thread.cjs').on('message', (seen) => {
  require('node:http').createServer((_, res) => res.end(JSON.stringify(seen))).listen(3459);
});
`,
};

const soft = expect.configure({ soft: true });

const extra = (page: Page, baseline: readonly Worker[]): number =>
  page.workers().filter((worker) => !baseline.includes(worker)).length;

test('the host keeps no Worker of a thread, however the thread or its process ends', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-worker-thread-host',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(page, '/scratch/many.cjs', MANY);
    await writeOwnerFile(page, '/scratch/live.cjs', LIVE);
    const baseline = page.workers();
    const gone = (what: string) =>
      expect.poll(() => extra(page, baseline), { message: what, timeout: 30_000 }).toBe(0);

    const many = await execLine(page, 'node many.cjs');
    // Node 24.16.0: a third each terminated (1), exited (3) and returned (0).
    expect(stripVTControlCharacters(many.out)).toContain('{"0":66,"1":67,"3":67}');
    expect(many.exit, many.out).toBe(0);
    await gone(`${String(THREADS)} threads`);

    for (const [how, exit] of [
      ['exit', 4],
      // Nested in the process, each of these kept its realm (compat process.md, ADR-0548).
      ['terminate', 4],
      ['terminate', 4],
      ['terminate', 4],
      ['throw', 1],
    ] as const) {
      const run = await execLine(page, `node live.cjs ${how}`);
      expect(run.out).toContain('up');
      expect(run.exit, run.out).toBe(exit);
      await gone(how);
    }
    const interrupted = await execLineKeys(page, 'node live.cjs', [{ after: 'up', key: '\x03' }]);
    // Which signal a Ctrl-C reports is the terminal's own contract, not this test's.
    expect(interrupted.exit.code, interrupted.out).toBeNull();
    await gone('Ctrl-C');
    const stopped = await execLineUntil(page, 'node live.cjs', 'up');
    expect(stopped.out).toContain('up');
    await gone('stopped');
  } finally {
    await closeOwner(page);
  }
});

/** Live Node: stdout and status of `node <argv>` over `files`. */
function node(dir: string, argv: readonly string[]): { out: string; exit: number | null } {
  const run = spawnSync(process.execPath, argv, { cwd: dir, encoding: 'utf8', timeout: 60_000 });
  return { out: run.stdout, exit: run.signal === null ? run.status : null };
}

/** The realms of the Workbench refuse, or fail to load, the `nth` one from here on. */
async function spoilWorker(
  owners: readonly Worker[],
  nth: number,
  how: 'refused' | 'missing',
): Promise<void> {
  for (const worker of owners) {
    await worker.evaluate(
      ({ nth, how }) => {
        const realm = globalThis as unknown as {
          Worker?: typeof Worker;
          realWorker?: typeof Worker;
        };
        realm.realWorker ??= realm.Worker;
        const Real = realm.realWorker;
        if (Real === undefined) return;
        let created = 0;
        realm.Worker = new Proxy(Real, {
          construct(_, [url, options]: [string | URL, WorkerOptions?]) {
            if (++created !== nth) return new Real(url, options);
            if (how === 'refused') throw new Error('no more Workers');
            return new Real('/no-such-worker.js', options);
          },
        });
      },
      { nth, how },
    );
  }
}

// ADR-0647 §4: who ends whom, now that a thread's creator does not hold its Worker. Each way an end
// starts × the depth it starts at × the main thread idle or blocked in `Atomics.wait`, against live Node.
test('every way a thread or its process ends, at each depth, main idle or blocked, is as in Node', async ({
  page,
}) => {
  test.setTimeout(420_000);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-thread-ends-'));
  const files = {
    'ends.cjs': THREAD_ENDS,
    'killer.cjs': THREAD_ENDS_KILLER,
    'refused.cjs': THREAD_REFUSED,
    'late.cjs': THREAD_STARTS_LATE,
  };
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-thread-ends',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
      await writeOwnerFile(page, `/scratch/${name}`, text);
    }
    const baseline = page.workers();
    const lines = (out: string) => stripVTControlCharacters(out).replaceAll('\r', '').trim();
    const same = async (argv: readonly string[]) => {
      const line = `node ${argv.join(' ')}`;
      const expected = node(dir, argv);
      const run = await execLineOutcome(page, line);
      // Before a fatal report, which prints rifty's own frames.
      soft(lines(run.out).startsWith(lines(expected.out)), `${line}\n${run.out}`).toBe(true);
      soft(run.exit.code, line).toBe(expected.exit);
      await soft.poll(() => extra(page, baseline), { message: line, timeout: 30_000 }).toBe(0);
    };

    await same(['ends.cjs']);
    for (const how of ['return', 'throw', 'exit']) await same(['late.cjs', how]);
    for (const how of ['return', 'throw', 'exit', 'signal', 'kill'])
      await same(['ends.cjs', how, 'idle']);
    await same(['ends.cjs', 'kill', 'blocked']);
    for (const mode of ['idle', 'blocked']) {
      for (const signal of ['SIGTERM', 'SIGKILL']) await same(['killer.cjs', signal, mode]);
      const line = `node ends.cjs hold ${mode}`;
      const interrupted = await execLineKeys(page, line, [{ after: 'up', key: '\x03' }]);
      soft(interrupted.exit.code, `Ctrl-C ${mode}`).toBeNull();
      await soft
        .poll(() => extra(page, baseline), { message: `Ctrl-C ${mode}`, timeout: 30_000 })
        .toBe(0);
      await execLineUntil(page, line, 'up');
      await soft
        .poll(() => extra(page, baseline), { message: `stop ${mode}`, timeout: 30_000 })
        .toBe(0);
    }
    // Node throws ERR_WORKER_INIT_FAILED from `new Worker()` (compat process.md): these are rifty's.
    for (const at of [1, 2]) {
      for (const mode of ['idle', 'blocked']) {
        for (const how of ['refused', 'missing'] as const) {
          // The program is the first Worker from here, then its threads.
          await spoilWorker(baseline, at + 2, how);
          const run = await execLine(page, `node refused.cjs ${at} ${mode}`);
          const events = how === 'refused' ? 'error no more Workers, exit 1' : 'exit 1';
          soft(lines(run.out), `${how} at ${at} ${mode}`).toContain(`${events}, sibling pong`);
          if (at === 2 && mode === 'blocked') soft(lines(run.out)).toContain('ok');
          await soft.poll(() => extra(page, baseline), { message: how, timeout: 30_000 }).toBe(0);
        }
      }
    }
  } finally {
    await closeOwner(page);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ADR-0647 §4: a thread's end is its creator's own call, so nothing it holds outlives the news of it.
test('what a thread holds is free once its end is known, as in Node, and already in the task of terminate()', async ({
  page,
}) => {
  // Up to 3.2 min in CI (#1240).
  test.setTimeout(420_000);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-thread-holds-'));
  const files = {
    'holds.cjs': THREAD_HOLDS,
    'busy.cjs': BUSY_PARENT,
    'blocked.cjs': BLOCKED_PARENT,
  };
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-thread-holds',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
      await writeOwnerFile(page, `/scratch/${name}`, text);
    }
    const lines = (out: string) => stripVTControlCharacters(out).replaceAll('\r', '').trim();
    for (const argv of [
      ...['terminate', 'exit', 'throw', 'process-exit', 'process-kill'].map((how) => [
        'holds.cjs',
        how,
        '3',
      ]),
      ['busy.cjs'],
    ]) {
      const line = `node ${argv.join(' ')}`;
      const expected = node(dir, argv);
      const run = await execLine(page, line);
      soft(lines(run.out), line).toBe(lines(expected.out));
      soft(run.exit, line).toBe(expected.exit);
    }
    // Not Node's: there the thread may still hold it here, and does more often than not.
    const now = await execLine(page, 'node holds.cjs now 3');
    soft(lines(now.out).split('\n')).toEqual(
      [0, 1].flatMap((depth) =>
        ['lock', 'port', 'writes', 'memory'].map((what) => `${what} ${depth} free 3 of 3`),
      ),
    );
    // Declared gap (backlog kernel/spawn-child-waits-for-a-blocked-parent): Node's answer is right.
    expect(lines(node(dir, ['blocked.cjs']).out)).toBe(
      '/ answered\n/fs answered\n/terminate answered\n/exit answered',
    );
    const blocked = await execLine(page, 'node blocked.cjs');
    soft(lines(blocked.out)).toBe(
      '/ answered\n/fs no answer\n/terminate no answer\n/exit no answer',
    );
  } finally {
    await closeOwner(page);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('@tailwindcss/oxide scans a tree of 30 directories (its pool waits in Atomics.wait)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-tailwind-oxide',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/package.json',
      '{\n  "name": "bu-tailwind-oxide",\n  "private": true,\n  "dependencies": {\n    "@tailwindcss/oxide": "4.3.5"\n  }\n}\n',
    );
    // Lock mode (ADR-0586): the install replays the committed lock; live (nightly) resolves fresh.
    const lock = registryLock('bu-tailwind-oxide');
    if (lock !== undefined) await writeOwnerFile(page, '/scratch/package-lock.json', lock);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(
      page,
      '/scratch/scan.mjs',
      `import { mkdirSync, writeFileSync } from 'node:fs';
import { Scanner } from '@tailwindcss/oxide';
for (let i = 0; i < 30; i++) {
  mkdirSync('src/d' + i, { recursive: true });
  for (let j = 0; j < 4; j++) writeFileSync('src/d' + i + '/f' + j + '.html', '<p class="p-' + i + ' text-red-' + (j + 1) * 100 + ' mt-[' + i + 'px]">');
}
const scanner = new Scanner({ sources: [{ base: process.cwd() + '/src', pattern: '**/*', negated: false }] });
const found = scanner.scan();
console.log(found.length, found.filter((name) => /^(p-|mt-)/.test(name)).length, scanner.files.length);
`,
    );
    const run = await execLine(page, 'node scan.mjs');
    // Live Node 24.16.0, same package version (2026-12-23).
    expect(stripVTControlCharacters(run.out).trim()).toBe('65 60 120');
    expect(run.exit, run.out).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

// The project's own server runs in a realm that is no `node <file>` child; its threads are the owner's too.
test("a thread of the project's server reads the project, starts a thread and runs a command", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-thread-of-server',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-server',
      id: 'scratch',
      starterId: 'thread-of-server',
      templateId: 'browser-unit:thread-of-server',
      files: { '/package.json': '{"name":"thread-of-server","private":true}\n', ...SERVER },
      firstMaterialization: { kind: 'install' },
      entryPath: '/server.cjs',
      port: 3459,
    },
  });
  try {
    const body = await page.evaluate(async (fixtureUrl) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      const { url } = await fixture.currentProject().run().ready;
      return await (await fetch(url)).text();
    }, sealedWorkbenchFixtureUrl);
    // Node 24.16.0, the same files.
    expect(JSON.parse(body)).toEqual({
      file: '/thread.cjs',
      read: 'data',
      command: 'data',
      inner: { file: '/thread.cjs', read: 'data', command: 'data' },
    });
  } finally {
    await closeOwner(page);
  }
});
