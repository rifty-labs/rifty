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
  console.log('L|' + name, code, JSON.stringify(out.split('\\n').filter((l) => l.startsWith('L|'))), seen, file);
};`;

export const exitListenerJobCases: readonly ProcessLifecycleCase[] = [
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
const w = new Worker('./thread-job.cjs');
w.on('message', (m) => console.log('L|message', m));
w.on('exit', (code) => console.log('L|thread exit', code));`,
      'thread-job.cjs': `process.on('exit', async () => {
  await null; require('node:worker_threads').parentPort.postMessage('last'); process.exitCode = 5;
});`,
    },
    nodeArgv: ['thread-jobs.cjs'],
  },
];
