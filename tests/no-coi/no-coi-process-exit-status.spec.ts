import { type Page, expect, test } from '@playwright/test';
import { callbackOracle, callbackThrow } from '../../packages/isolate-host/tests/zlib-scenario.ts';
import { exitListenerJobSingleCases } from '../browser-unit/fixtures/exit-listener-jobs-programs.ts';
import {
  type ProcessLifecycleCase,
  exitingFlagCases,
  httpBodyCases,
  lifecycleRows,
  poolExitCases,
  processLifecycleCases,
  roundFourCases,
  runLifecycleOracle,
} from '../browser-unit/fixtures/process-lifecycle-cases.ts';

// ADR-0445 in-process hosts (no control port): the no-COI project command and
// runBin report the process's terminal status as live Node does. Each program
// runs verbatim in Node (the oracle) and in the no-COI toolchain realm; status,
// `L|` rows and the loud marker must match. A throwing `uncaughtException`
// listener is 7, never the natural exit's 0 (the exit request only reached the
// absent control port).

const root = process.cwd().replaceAll('\\', '/');
const EXIT_ROW = "process.on('exit', (c) => console.log('L|exit', c, process.exitCode));";
const LISTENER_THROWS =
  "process.on('uncaughtException', () => { throw new Error('LISTENER-THREW'); });";

const shared = (name: string): ProcessLifecycleCase => {
  const found = processLifecycleCases.find((testCase) => testCase.name === name);
  if (found === undefined) throw new Error(`missing shared lifecycle case ${name}`);
  return found;
};

function program(name: string, source: string, fatal?: string): ProcessLifecycleCase {
  return {
    name,
    files: { [`${name}.cjs`]: source },
    nodeArgv: [`${name}.cjs`],
    ...(fatal === undefined ? {} : { fatal }),
  };
}

const listenerThrowRejection = program(
  'listener-throw-rejection',
  `${EXIT_ROW}\n${LISTENER_THROWS}\nPromise.reject(new Error('rejected'));`,
  'LISTENER-THREW',
);
const listenerThrowTimer = program(
  'listener-throw-timer',
  `${EXIT_ROW}\n${LISTENER_THROWS}
setTimeout(() => { throw new Error('timer'); }, 0);
setTimeout(() => console.log('L|never'), 50);`,
  'LISTENER-THREW',
);
const listenerThrowLive = program(
  'listener-throw-live-interval',
  `${LISTENER_THROWS}\nsetInterval(() => {}, 1000);\nsetTimeout(() => { throw new Error('timer'); }, 0);`,
  'LISTENER-THREW',
);
// ADR-0445: no timer of a process runs after its terminal — neither one an
// 'exit' listener arms nor an unref'd one.
const unrefInterval = program(
  'unref-interval',
  `${EXIT_ROW}\nsetInterval(() => console.log('L|tick'), 20).unref();`,
);
// A listening server holds the process until its `unref()`; an open connection still does.
const unrefServer = program(
  'unref-server',
  `${EXIT_ROW}
const http = require('http');
const s = http.createServer((q, r) => r.end('ok')).on('error', (e) => console.log('L|' + e.code));
s.listen(4397, () => {
  s.unref();
  http.get({ port: 4397, agent: false }, (r) => r.resume().on('end', () => console.log('L|end ' + s.listening)));
});`,
);
// Node src/node_errors.cc TriggerUncaughtException: a no-listener entry throw
// exits with the 'exit' listeners' exitCode, before any timer; an entry exit()
// also ends the process before a 0 ms timer queued ahead of it.
const fatalEntryExitCode = program(
  'fatal-entry-exit-code',
  "process.on('exit', () => { process.exitCode = 5; });\nthrow new Error('FATAL-EXIT-CODE');",
  'FATAL-EXIT-CODE',
);
const fatalEntryTimer = program(
  'fatal-entry-timer',
  `${EXIT_ROW}\nsetTimeout(() => console.log('L|after'), 0);\nthrow new Error('FATAL-ENTRY-TIMER');`,
  'FATAL-ENTRY-TIMER',
);
const exitEntryTimer = program(
  'exit-entry-timer',
  `${EXIT_ROW}\nsetTimeout(() => console.log('L|after'), 0);\nprocess.exit(3);`,
);
// The status is read after the 'exit' listeners, before any later task; the
// report goes to fd 2, not a guest-patched process.stderr.write.
const evalFatalMicrotask = {
  name: 'eval-fatal-microtask-exit-code',
  files: {},
  nodeArgv: [
    '-e',
    "Promise.resolve().then(()=>{process.exitCode=5});throw new Error('FATAL-MICRO')",
  ],
  line: `node -e "Promise.resolve().then(()=>{process.exitCode=5});throw new Error('FATAL-MICRO')"`,
  fatal: 'FATAL-MICRO',
};
// An exit from a microtask the synchronous eval queued ends before any later
// task: the 'exit' listener once, no code after exit(), a pending timer never runs.
const microtaskExit = (delay: number) =>
  `process.on('exit',(c)=>console.log('L|exit',c));setTimeout(()=>console.log('L|timer'),${delay});console.log('L|before');Promise.resolve().then(()=>{process.exit(3);console.log('L|after')})`;
const evalCase = (name: string, source: string, fatal?: string): ProcessLifecycleCase => ({
  name,
  files: {},
  nodeArgv: ['-e', source],
  line: `node -e "${source}"`,
  ...(fatal === undefined ? {} : { fatal }),
});
const evalMicrotaskExit = evalCase('eval-microtask-exit', microtaskExit(50));
// A file entry has no eval lifecycle: the same exits from its microtasks.
const fileMicrotaskExit = program('file-microtask-exit', microtaskExit(50));
const fileQueueMicrotaskExit = program(
  'file-queue-microtask-exit',
  "console.log('L|before');queueMicrotask(()=>process.exit(4))",
);
// Node reads the status after its report: a write the report's own `stack`
// getter makes counts, on the entry terminal and the rejection trap alike.
const GETTER = (marker: string) =>
  `const e = new Error('${marker}');\nObject.defineProperty(e, 'stack', { get() { process.exitCode = 5; return 'Error: ${marker}'; } });`;
const fatalStackGetter = program(
  'fatal-stack-getter-exit-code',
  `${GETTER('FATAL-GETTER')}\nthrow e;`,
  'FATAL-GETTER',
);
const rejectionStackGetter = program(
  'fatal-rejection-stack-getter-exit-code',
  `${GETTER('FATAL-REJ-GETTER')}\nPromise.reject(e);`,
  'FATAL-REJ-GETTER',
);
const fatalSilencedStderr = program(
  'fatal-silenced-stderr',
  "process.stderr.write = () => true;\nthrow new Error('FATAL-SILENCED');",
  'FATAL-SILENCED',
);
const fatalThrowingStderr = program(
  'fatal-throwing-stderr',
  "process.stderr.write = () => { throw new Error('write'); };\nthrow new Error('FATAL-THROWING');",
  'FATAL-THROWING',
);

// Node queues no nextTick once exiting: a tick an 'exit' listener queues never runs, so its
// fs call after the command's teardown cannot crash the worker (PR #486; was `failed`, ENOENT).
const exitListenerTickStat = program(
  'exit-listener-tick-fs-stat',
  `${EXIT_ROW}\nprocess.on('exit', () => process.nextTick(() => require('fs').statSync('.')));`,
);
const exitListenerTickAppend = program(
  'exit-listener-tick-fs-append',
  `${EXIT_ROW}\nprocess.on('exit', () => process.nextTick(() => require('fs').appendFileSync('t', '1')));`,
);

const exitListenerJobs = exitListenerJobSingleCases.map((testCase) => ({
  ...testCase,
  name: `job-${testCase.name}`,
}));

// Whatever ends the program by an error, the process reports it and ends; its realm lives on.
const lateThrows = Object.entries({
  entry: "throw new Error('LATE')",
  'entry-exit-code':
    "process.on('exit', () => { process.exitCode = 5; });\nthrow new Error('LATE')",
  rejection: "Promise.reject(new Error('LATE'))",
  timer: "setTimeout(() => { throw new Error('LATE'); }, 1)",
  'next-tick': "process.nextTick(() => { throw new Error('LATE'); })",
  microtask: "queueMicrotask(() => { throw new Error('LATE'); })",
  'fs-callback': "require('fs').stat('.', () => { throw new Error('LATE'); })",
  'event-listener':
    "require('stream').Readable.from(['a']).on('data', () => { throw new Error('LATE'); })",
  'exit-listener': "process.exitCode = 8;\nprocess.on('exit', () => { throw new Error('LATE'); })",
  'exit-code':
    "process.on('exit', () => { process.exitCode = 5; });\nsetImmediate(() => { throw new Error('LATE'); })",
}).map(([name, source]) =>
  program(`late-throw-${name}`, `${EXIT_ROW}\nconsole.log('L|before');\n${source};`, 'LATE'),
);
/** What the first error's listener queued throws next, still inside that error's own `error` event. */
const thrownByHandler = (['nextTick', 'queueMicrotask', 'then-stat'] as const).map((how) => {
  const second = `() => { throw new Error('two'); }`;
  const queue = {
    nextTick: `process.nextTick(${second})`,
    queueMicrotask: `queueMicrotask(${second})`,
    'then-stat': `Promise.resolve().then(() => process.nextTick(${second}))`,
  }[how];
  return program(
    `handler-queues-throw-${how}`,
    `${EXIT_ROW}
process.on('uncaughtException', (e) => {
  console.log('L|caught', e.message);
  if (e.message === 'one') ${queue};
});
setTimeout(() => { throw new Error('one'); }, 1);
setTimeout(() => console.log('L|later'), 20);`,
  );
});
/** The exit goes on once a listener took what another one of it threw. */
const exitListenerCaught = program(
  'exit-listener-throw-caught',
  `process.on('uncaughtException', (e, origin) => console.log('L|caught', e.message, origin));
process.on('exit', (c) => { console.log('L|exit', c); process.exitCode = 4; throw new Error('LATE'); });`,
);
/** The entry's evaluation never ends: the error does. */
const suspendedThrows = Object.entries({
  timer: "setTimeout(() => { throw new Error('LATE'); }, 1)",
  rejection: "setTimeout(() => Promise.reject(new Error('LATE')), 1)",
}).map(([name, source]): ProcessLifecycleCase => {
  const file = `suspended-throw-${name}.mjs`;
  return {
    name: `suspended-throw-${name}`,
    files: {
      [file]: `${EXIT_ROW}\n${source};\nawait new Promise(() => {});\nconsole.log('L|on');`,
    },
    nodeArgv: [file],
    line: `node ${file}`,
    fatal: 'LATE',
  };
});

const commandCases: readonly ProcessLifecycleCase[] = [
  ...lateThrows,
  ...suspendedThrows,
  exitListenerCaught,
  ...thrownByHandler,
  evalCase('eval-late-throw', "setTimeout(() => { throw new Error('LATE') }, 1)", 'LATE'),
  evalCase('eval-late-rejection', "setTimeout(() => Promise.reject(new Error('LATE')), 1)", 'LATE'),
  ...exitingFlagCases,
  // The jobs an `'exit'` listener queues run before the command ends, as in Node.
  ...exitListenerJobs,
  ...roundFourCases,
  // A late throw nobody listens for crashes this host's worker (distribution/no-coi-command-unhandled-rejection-exit).
  ...httpBodyCases.filter((testCase) => testCase.fatal === undefined),
  ...poolExitCases,
  program(
    'zlib-immediate-exit',
    "require('zlib').gzip('hello', () => console.log('L|late')); setImmediate(() => process.exit(0));",
  ),
  program(
    'zlib-data-exit',
    "require('zlib').createGzip().on('data', () => process.exit(4)).end('ok')",
  ),
  program('zlib-callback-exit', "require('zlib').gzip('hello', () => process.exit(2))"),
  program(
    'zlib-in-flight',
    "require('zlib').gzip('hello', () => console.log('L|late')); process.exit(3);",
  ),
  exitListenerTickStat,
  exitListenerTickAppend,
  listenerThrowRejection,
  listenerThrowTimer,
  listenerThrowLive,
  {
    name: 'eval-listener-throw',
    files: {},
    nodeArgv: [
      '-e',
      "process.on('uncaughtException',()=>{throw new Error('LISTENER-THREW')});setTimeout(()=>{throw new Error('timer')},0)",
    ],
    line: `node -e "process.on('uncaughtException',()=>{throw new Error('LISTENER-THREW')});setTimeout(()=>{throw new Error('timer')},0)"`,
    fatal: 'LISTENER-THREW',
  },
  shared('exit-in-uncaught-handler'),
  shared('fatal-rejection'),
  shared('natural-exit-code'),
  shared('exit-listener-timer'),
  unrefInterval,
  unrefServer,
  fatalEntryExitCode,
  fatalEntryTimer,
  exitEntryTimer,
  evalFatalMicrotask,
  evalMicrotaskExit,
  fileMicrotaskExit,
  fileQueueMicrotaskExit,
  fatalStackGetter,
  rejectionStackGetter,
  fatalSilencedStderr,
  fatalThrowingStderr,
];

const binCases: readonly ProcessLifecycleCase[] = [
  ...roundFourCases.filter((testCase) => testCase.name.startsWith('tick-')),
  listenerThrowRejection,
  listenerThrowTimer,
  shared('exit-listener-reassign'),
  shared('exit-reentrant'),
  shared('natural-exit'),
  shared('exit-listener-timer'),
  unrefInterval,
  shared('fatal-rejection'),
  shared('exiting-deleted-tick'),
  ...exitListenerJobs.filter((testCase) => testCase.line === undefined),
  // `runBin` rejects with an error of the entry itself (below).
  ...lateThrows.filter((testCase) => !testCase.name.startsWith('late-throw-entry')),
  ...suspendedThrows,
  exitListenerCaught,
];

/** Same program behind a `.bin` launcher, as npm links it (Node runs the shim). */
function asBin(testCase: ProcessLifecycleCase): ProcessLifecycleCase {
  const [file] = Object.keys(testCase.files);
  const source = file === undefined ? undefined : testCase.files[file];
  if (file === undefined || source === undefined) throw new Error(`${testCase.name} has no file`);
  const bin = `exit-${testCase.name}`;
  return {
    name: testCase.name,
    files: {
      [`node_modules/${bin}/${file}`]: source,
      [`node_modules/.bin/${bin}`]: `#!/usr/bin/env node\nimport('../${bin}/${file}');\n`,
    },
    nodeArgv: [`node_modules/.bin/${bin}`],
    ...(testCase.fatal === undefined ? {} : { fatal: testCase.fatal }),
  };
}

interface Observed {
  readonly exit: number | null | 'timeout';
  readonly stdout: string;
  readonly stderr: string;
}

async function expectNodeStatus(
  testCase: ProcessLifecycleCase,
  observed: Observed,
  label: string,
): Promise<void> {
  const oracle = await runLifecycleOracle(testCase);
  if (testCase.fatal !== undefined) expect(oracle.stderr).toContain(testCase.fatal);
  expect(
    {
      exit: observed.exit,
      rows: lifecycleRows(observed.stdout),
      fatal: testCase.fatal === undefined || observed.stderr.includes(testCase.fatal),
    },
    `${label} ${testCase.name} vs Node ${oracle.version}\n${observed.stdout}\n${observed.stderr}`,
  ).toEqual({ exit: oracle.code, rows: lifecycleRows(oracle.stdout), fatal: true });
}

/** One `sandbox.project().run(line)` in the no-COI toolchain realm. */
async function runProjectCommand(
  page: Page,
  testCase: ProcessLifecycleCase,
  runs = 1,
): Promise<Observed> {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, files, line, runs }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/exit-status/.keep', '');
        for (const [path, content] of Object.entries(files)) {
          await sandbox.fs.writeFile(`/exit-status/${path}`, content);
        }
        const project = sandbox.project({ root: '/exit-status' });
        for (let n = 1; n < runs; n++) await project.run(line).completion;
        const run = project.run(line);
        const timeout = new Promise<'timeout'>((resolve) =>
          setTimeout(() => resolve('timeout'), 20_000),
        );
        const outcome = await Promise.race([run.completion, timeout]);
        if (outcome === 'timeout') return { exit: 'timeout' as const, stdout: '', stderr: '' };
        return {
          exit: outcome.status === 'exited' ? outcome.exitCode : null,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
        };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root,
      files: testCase.files,
      line: testCase.line ?? `node ${testCase.nodeArgv.join(' ')}`,
      runs,
    },
  );
}

for (const testCase of commandCases) {
  test(`project command reports Node's status: ${testCase.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    await expectNodeStatus(testCase, await runProjectCommand(page, testCase), 'project command');
  });
}

test('a server left listening by one command is gone in the next', async ({ page }) => {
  test.setTimeout(120_000);
  await expectNodeStatus(unrefServer, await runProjectCommand(page, unrefServer, 2), 'second run');
});

// Declared gap (backlog runtime-js/node-eval-work-queued-at-exit-runs): work already
// queued when exit() runs still runs and prints here; the status is Node's. Pinned
// exactly, so a fix or another regression turns it red. Rows with no extra equal Node.
const QUEUED_EXIT = 'Promise.resolve().then(()=>process.exit(3))';
const queuedAtExit: readonly {
  readonly testCase: ProcessLifecycleCase;
  readonly extra: readonly string[];
}[] = [
  // A timer, an immediate or an fs request queued at exit() runs nothing, as in Node
  // (a dying process runs no queued timer, parity timers/fatal-queued-timer, or immediate,
  // runtime-js/fs-callbacks-io-turn; the process end settles no fs request).
  // Node v24.16.0: no output, exit 3.
  { testCase: evalCase('ripe-timer', microtaskExit(0)), extra: [] },
  {
    testCase: evalCase('immediate', `setImmediate(()=>console.log('L|immediate'));${QUEUED_EXIT}`),
    extra: [],
  },
  {
    testCase: evalCase(
      'fs-callback',
      `require('fs').stat('.',()=>console.log('L|fs'));${QUEUED_EXIT}`,
    ),
    extra: [],
  },
  {
    testCase: evalCase(
      'exit-listener-timer',
      `process.on('exit',()=>setTimeout(()=>console.log('L|exit-timer'),0));${QUEUED_EXIT}`,
    ),
    extra: [],
  },
  {
    testCase: evalCase(
      'exit-listener-microtask',
      `process.on('exit',()=>queueMicrotask(()=>console.log('L|exit-micro')));${QUEUED_EXIT}`,
    ),
    extra: ['L|exit-micro'],
  },
  {
    testCase: evalCase(
      'sync-exit-microtask',
      "Promise.resolve().then(()=>console.log('L|micro'));process.exit(3)",
    ),
    extra: ['L|micro'],
  },
  {
    testCase: evalCase(
      'timer-exit-microtask',
      "setTimeout(()=>{Promise.resolve().then(()=>console.log('L|micro'));process.exit(3)},1)",
    ),
    extra: ['L|micro'],
  },
];

for (const { testCase, extra } of queuedAtExit) {
  const verdict = extra.length === 0 ? 'runs nothing, as Node' : 'declared: still prints';
  test(`work queued at exit() ${verdict}: ${testCase.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    const oracle = await runLifecycleOracle(testCase);
    const observed = await runProjectCommand(page, testCase);
    expect({ exit: observed.exit, rows: lifecycleRows(observed.stdout) }).toEqual({
      exit: oracle.code,
      rows: [...lifecycleRows(oracle.stdout), ...extra],
    });
  });
}

for (const testCase of binCases.map(asBin)) {
  test(`runBin reports Node's status: ${testCase.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, binPath }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        let stdout = '';
        let stderr = '';
        const off = sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout') stdout += event.chunk ?? '';
          if (event.type === 'stderr') stderr += event.chunk ?? '';
        });
        try {
          for (const [path, content] of Object.entries(files)) {
            await sandbox.fs.writeFile(`/exit-status/${path}`, content);
          }
          const timeout = new Promise<'timeout'>((resolve) =>
            setTimeout(() => resolve('timeout'), 20_000),
          );
          const outcome = await Promise.race([
            sandbox.toolchain.runBin({ cwd: '/exit-status', binPath, args: [] }),
            timeout,
          ]);
          // A dead process's timer must not print after runBin returned.
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { exit: outcome === 'timeout' ? outcome : outcome.exitCode, stdout, stderr };
        } finally {
          off();
          sandbox.dispose();
        }
      },
      { root, files: testCase.files, binPath: `/exit-status/${testCase.nodeArgv[0]}` },
    );
    await expectNodeStatus(testCase, observed, 'runBin');
  });
}

test("runBin rejects with the entry's own error, reported on stderr as Node does", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const entry = lateThrows.find((testCase) => testCase.name === 'late-throw-entry');
  if (entry === undefined) throw new Error('missing case late-throw-entry');
  const testCase = asBin(entry);
  const oracle = await runLifecycleOracle(testCase);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, binPath }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const out = { stdout: '', stderr: '' };
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stdout' || event.type === 'stderr') out[event.type] += event.chunk;
      });
      try {
        for (const [path, content] of Object.entries(files))
          await sandbox.fs.writeFile(`/exit-status/${path}`, content);
        const run = () =>
          sandbox.toolchain.runBin({ cwd: '/exit-status', binPath, args: [] }).then(
            () => 'resolved',
            (error: Error) => `${error.name}: ${error.message}`,
          );
        return { first: await run(), ...out, second: await run() };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: testCase.files, binPath: `/exit-status/${testCase.nodeArgv[0]}` },
  );
  expect(observed).toMatchObject({ first: 'Error: LATE', second: 'Error: LATE' });
  expect(lifecycleRows(observed.stdout)).toEqual(lifecycleRows(oracle.stdout));
  expect(oracle.stderr).toContain('\nError: LATE\n');
  expect(observed.stderr.split('Error: LATE\n')).toHaveLength(2);
});

// Each invocation is its own Node process: a finished one's listeners never run
// in the next (its 'exit' listener neither prints nor sets the next status; its
// 'uncaughtException' listener does not handle the next one's rejection).
const firstProcess = program(
  'first-listeners',
  `process.on('exit', (c) => { console.log('L|exit-first', c); process.exitCode = 5; });
process.on('uncaughtException', (e) => console.log('L|caught-first', e.message));
console.log('L|first');`,
);
const diesLate = program(
  'dies-late',
  `require('fs').writeFileSync('kept.txt', 'kept');
setTimeout(() => { console.log('L|dies'); throw new Error('LATE'); }, 1);`,
  'LATE',
);
const readsAfter = program(
  'reads-after',
  "console.log('L|' + require('fs').readFileSync('kept.txt', 'utf8'));",
);
const secondProcess = program(
  'second-rejects',
  `${EXIT_ROW}\nconsole.log('L|second');\nPromise.reject(new Error('second-rejected'));`,
  'second-rejected',
);

for (const host of ['project command', 'runBin'] as const) {
  test(`${host} ends each process's listeners with it`, async ({ page }) => {
    test.setTimeout(120_000);
    const runs =
      host === 'runBin'
        ? [firstProcess, secondProcess, diesLate, readsAfter].map(asBin)
        : [firstProcess, secondProcess, diesLate, readsAfter];
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, host, runs }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        let stdout = '';
        const off = sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout') stdout += event.chunk ?? '';
        });
        try {
          await sandbox.fs.writeFile('/exit-status/.keep', '');
          for (const run of runs) {
            for (const [path, content] of Object.entries(run.files)) {
              await sandbox.fs.writeFile(`/exit-status/${path}`, content);
            }
          }
          const results: { exit: number | null; stdout: string }[] = [];
          for (const run of runs) {
            if (host === 'runBin') {
              stdout = '';
              const { exitCode } = await sandbox.toolchain.runBin({
                cwd: '/exit-status',
                binPath: `/exit-status/${run.nodeArgv[0]}`,
                args: [],
              });
              await new Promise((resolve) => setTimeout(resolve, 50));
              results.push({ exit: exitCode, stdout });
            } else {
              const done = await sandbox
                .project({ root: '/exit-status' })
                .run(`node ${run.nodeArgv[0]}`).completion;
              results.push({
                exit: done.status === 'exited' ? done.exitCode : null,
                stdout: done.stdout,
              });
            }
          }
          return results;
        } finally {
          off();
          sandbox.dispose();
        }
      },
      { root, host, runs },
    );
    const oracle: { exit: number | null; rows: string[] }[] = [];
    for (const run of runs) {
      // Each in a directory of its own.
      const files = run.name === readsAfter.name ? { ...run.files, 'kept.txt': 'kept' } : run.files;
      const node = await runLifecycleOracle({ ...run, files });
      if (run.fatal !== undefined) expect(node.stderr).toContain(run.fatal);
      oracle.push({ exit: node.code, rows: lifecycleRows(node.stdout) });
    }
    expect(
      observed.map((run) => ({ exit: run.exit, rows: lifecycleRows(run.stdout) })),
      `${host} vs Node`,
    ).toEqual(oracle);
  });
}

// `exit()` takes the server with the process, though the realm lives on.
test('project command keeps its status when an exited process leaves a listening server', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile(
          '/exit-status/server-exit.cjs',
          "require('node:fs').writeFileSync('made.txt', 'made'); const server = require('node:http').createServer((q, r) => r.end('alive'));\n" +
            'server.listen(5197, () => setTimeout(() => process.exit(2), 10));',
        );
        const project = sandbox.project({ root: '/exit-status' });
        const exited = await project.run('node server-exit.cjs').completion;
        const next = await project.run('cat made.txt').completion;
        return {
          exited: {
            status: exited.status,
            exitCode: exited.exitCode,
            worker: exited.worker,
            error: exited.error?.message,
          },
          next: { status: next.status, exitCode: next.exitCode, stdout: next.stdout },
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root },
  );
  expect(observed).toEqual({
    exited: { status: 'exited', exitCode: 2, worker: 'retained', error: undefined },
    next: { status: 'exited', exitCode: 0, stdout: 'made' },
  });
});

// A callback's throw ends its process, handled or not; the worker stays.
test('zlib callback throws with and without an uncaughtException listener', async ({ page }) => {
  const oracle = callbackOracle();
  const handled = program(
    'handled',
    `
    const z = require('node:zlib');
    process.on('uncaughtException', err => console.log('caught', err.message));
    z.gzip('hello', () => {
      z.deflate('next', (err, result) => console.log(z.inflateSync(result).toString()));
      throw Error('cb-boom');
    });
  `,
  );
  const node = await runLifecycleOracle(handled);
  expect(node.code).toBe(0);
  expect(node.stdout).toBe('caught cb-boom\nnext\n');
  await page.goto('/no-coi-harness.html');
  const runs = await page.evaluate(
    async ({ root, fatal, handled }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/exit-status/fatal.cjs', fatal);
        await sandbox.fs.writeFile('/exit-status/handled.cjs', handled);
        const project = sandbox.project({ root: '/exit-status' });
        const ended = await project.run('node fatal.cjs').completion;
        const next = await project.run('node handled.cjs').completion;
        return { fatal: ended, next };
      } finally {
        sandbox.dispose();
      }
    },
    { root, fatal: callbackThrow, handled: handled.files['handled.cjs'] },
  );
  expect(runs.fatal).toMatchObject({
    status: 'exited',
    exitCode: oracle.exitCode,
    worker: 'retained',
    stderr: expect.stringContaining(oracle.diagnostic),
    stdout: oracle.stdout,
  });
  expect(runs.next).toMatchObject({
    status: 'exited',
    exitCode: node.code,
    worker: 'retained',
    stdout: node.stdout,
    stderr: node.stderr,
  });
});
