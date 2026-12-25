/**
 * What an `'exit'` listener queues at a natural exit, on every end a kernel child has: from the
 * terminal, `spawn`, `execSync`, a thread. Node runs the jobs, then reads `exitCode`.
 */
import type { ProcessLifecycleCase } from './process-lifecycle-cases.ts';

const JOBS: Readonly<Record<string, { readonly source: string; readonly fatal?: string }>> = {
  line: {
    source: `process.on('exit', async () => { console.log('L|closing'); await null; console.log('L|saved'); });`,
  },
  chain: {
    source: `process.on('exit', async () => { for (let i = 0; i < 2000; i++) await null; console.log('L|2000 jobs'); });`,
  },
  status: {
    source: `process.on('exit', async () => { await null; process.exitCode = 4; console.log('L|set'); });`,
  },
  rejects: {
    source: `process.on('exit', async () => { console.log('L|closing'); await null; throw new Error('CLEANUP'); });`,
    fatal: 'CLEANUP',
  },
  throws: {
    source: `process.on('exit', () => queueMicrotask(() => { console.log('L|job'); throw new Error('JOB'); }));`,
    fatal: 'JOB',
  },
  exits: {
    source: `process.on('exit', (c) => console.log('L|exit ' + c));
process.on('exit', async () => { await null; process.exit(6); });`,
  },
  handled: {
    source: `process.on('unhandledRejection', (e) => console.log('L|handled', e.message));
process.on('exit', async () => { await null; throw new Error('LATE'); });`,
  },
  // A rejection handler's own rejection is one more.
  'handler-rejects': {
    source: `process.once('unhandledRejection', async (e) => { console.log('L|handled', e.message); await null; throw new Error('SECOND'); });
process.on('exit', async () => { await null; throw new Error('FIRST'); });`,
    fatal: 'SECOND',
  },
  // Timers, immediates and I/O callbacks of an ending process never run.
  order: {
    source: `process.on('exit', () => {
  setTimeout(() => console.log('L|timer'), 0);
  setImmediate(() => console.log('L|immediate'));
  require('node:fs').readFile(__filename, () => console.log('L|io'));
  process.nextTick(() => console.log('L|tick'));
  Promise.resolve().then(() => console.log('L|p1')).then(() => console.log('L|p2'));
  queueMicrotask(() => console.log('L|m'));
  console.log('L|sync');
});`,
  },
  file: {
    source: `process.on('exit', async () => { await null; require('node:fs').writeFileSync(process.argv[2] ?? 'saved.txt', 'saved'); });`,
  },
};

const files = Object.fromEntries(
  Object.entries(JOBS).map(([name, { source }]) => [`job-${name}.cjs`, source]),
);

const direct = Object.entries(JOBS).map(
  ([name, { fatal }]): ProcessLifecycleCase => ({
    name,
    files: { [`job-${name}.cjs`]: files[`job-${name}.cjs`] as string },
    nodeArgv: [`job-${name}.cjs`],
    ...(fatal === undefined ? {} : { fatal }),
  }),
);

const ROW = `const names = ${JSON.stringify(Object.keys(JOBS))};
const fatals = ${JSON.stringify(Object.fromEntries(Object.entries(JOBS).map(([name, { fatal }]) => [name, fatal])))};
const row = (name, code, out, err) => {
  const seen = fatals[name] === undefined || err.includes(fatals[name]);
  const file = name === 'file' ? fs.readFileSync('file.txt', 'utf8') : '';
  if (file) fs.unlinkSync('file.txt');
  console.log('L|' + name, code, JSON.stringify(out.split('\\n').filter((l) => l.startsWith('L|'))), seen, file);
};`;

/** One process per case, no child: what a no-COI project command runs too. */
export const exitListenerJobSingleCases: readonly ProcessLifecycleCase[] = [
  ...direct,
  {
    name: 'eval',
    files: {},
    nodeArgv: [
      '-e',
      "process.on('exit',async()=>{await 0;process.exitCode=4;console.log('L|eval')})",
    ],
    line: `node -e "process.on('exit',async()=>{await 0;process.exitCode=4;console.log('L|eval')})"`,
  },
];

export const exitListenerJobCases: readonly ProcessLifecycleCase[] = [
  ...exitListenerJobSingleCases,
  {
    name: 'spawn',
    files: {
      ...files,
      'spawn-jobs.cjs': `const { spawn } = require('node:child_process'); const fs = require('node:fs');
${ROW}
const one = (name) => new Promise((done) => {
  const child = spawn('node', ['job-' + name + '.cjs', 'file.txt']); let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => { row(name, code, out, err); done(); });
});
(async () => { for (const name of names) await one(name); })();`,
    },
    nodeArgv: ['spawn-jobs.cjs'],
  },
  // rifty's execSync error has the status and stdout in no field of their own.
  {
    name: 'exec-sync',
    files: {
      ...files,
      'exec-jobs.cjs': `const { execSync } = require('node:child_process'); const fs = require('node:fs');
${ROW}
for (const name of names) {
  try { row(name, 'ended', execSync('node job-' + name + '.cjs file.txt', { stdio: 'pipe' }).toString(), ''); }
  catch (e) { row(name, 'failed', '', e.message); }
}`,
    },
    nodeArgv: ['exec-jobs.cjs'],
  },
  {
    name: 'thread',
    files: {
      'thread-jobs.cjs': `const { Worker } = require('node:worker_threads');
const one = (status) => new Promise((done) => {
  const w = new Worker('./thread-job.cjs', { workerData: status });
  const seen = []; // Two ports: in Node too either comes first (7% of runs the error).
  w.on('message', (m) => seen.push('L|message ' + m));
  w.on('error', (e) => seen.push('L|error ' + e.message));
  w.on('exit', (code) => { for (const row of seen.sort()) console.log(row); console.log('L|thread exit', code); done(); });
});
(async () => { await one('status'); await one('throws'); })();`,
      'thread-job.cjs': `const { parentPort, workerData } = require('node:worker_threads');
process.on('exit', async () => {
  await null; parentPort.postMessage('last');
  if (workerData === 'throws') throw new Error('THREAD');
  process.exitCode = 5;
});`,
    },
    nodeArgv: ['thread-jobs.cjs'],
  },
  // What a thread, a child or a caught signal brings once `'exit'` began never reaches a listener.
  // A forked child's messages: `channel.unref()` is a gap, so that child holds its parent.
  {
    name: 'late-events',
    files: {
      'late-events.cjs': `const { Worker } = require('node:worker_threads'); const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
let ended = false; const late = new Set();
const seen = (name) => () => { if (ended && !late.has(name)) { late.add(name); console.log('L|late', name); process.exitCode = 9; } };
const cell = new Int32Array(new SharedArrayBuffer(4));
(async () => {
  const w = new Worker('./late-thread.cjs'); w.on('message', seen('thread message'));
  const c = spawn('node', ['late-child.cjs']); c.stdout.on('data', seen('child output'));
  await new Promise((ready) => w.once('message', ready)); await new Promise((ready) => c.stdout.once('data', ready));
  await sleep(50);
  w.unref(); c.unref(); for (const pipe of c.stdio) pipe.unref();
  process.on('exit', async () => {
    ended = true; w.postMessage('ended'); Atomics.wait(cell, 0, 0, 200);
    for (let i = 0; i < 100; i++) await null;
    console.log('L|end'); c.kill('SIGKILL');
  });
})();`,
      'late-thread.cjs': `const { parentPort } = require('node:worker_threads');
setInterval(() => parentPort.postMessage(1), 5); parentPort.on('message', () => console.log('L|late thread output'));`,
      'late-child.cjs': `setInterval(() => console.log('child'), 5);`,
    },
    nodeArgv: ['late-events.cjs'],
  },
  {
    name: 'late-signal',
    files: {
      'late-signal.cjs': `const c = require('node:child_process').spawn('node', ['late-signal-child.cjs']);
let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stdout.once('data', () => c.kill('SIGUSR2'));
c.on('close', (code) => { console.log(out.trim()); console.log('L|status', code); });`,
      'late-signal-child.cjs': `let ended = false;
process.on('SIGUSR2', () => { if (ended) { console.log('L|late signal'); process.exitCode = 9; } });
process.on('exit', async () => {
  ended = true; console.log('L|exit');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  await null; console.log('L|end');
});`,
    },
    nodeArgv: ['late-signal.cjs'],
  },
];
