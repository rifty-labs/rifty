import { basename } from 'node:path';
import envSemantics from '../../../tools/node-parity-runner/cases/worker_threads/env-semantics.case.ts';
import evalSource from '../../../tools/node-parity-runner/cases/worker_threads/eval.case.ts';
import execArgvStartup from '../../../tools/node-parity-runner/cases/worker_threads/exec-argv-startup.case.ts';
import execArgvValidation from '../../../tools/node-parity-runner/cases/worker_threads/exec-argv-validation.case.ts';
import fatalQueuedTimer from '../../../tools/node-parity-runner/cases/worker_threads/fatal-queued-timer.case.ts';
import parentEventSurface from '../../../tools/node-parity-runner/cases/worker_threads/parent-event-surface.case.ts';
import parentPortAsyncListener from '../../../tools/node-parity-runner/cases/worker_threads/parent-port-async-listener.case.ts';
import parentPortWaiting from '../../../tools/node-parity-runner/cases/worker_threads/parent-port-waiting.case.ts';
import scriptEntryContract from '../../../tools/node-parity-runner/cases/worker_threads/script-entry-contract.case.ts';
import stdioExitOrder from '../../../tools/node-parity-runner/cases/worker_threads/stdio-exit-order.case.ts';
import stdioStreams from '../../../tools/node-parity-runner/cases/worker_threads/stdio-streams.case.ts';
import terminateCallback from '../../../tools/node-parity-runner/cases/worker_threads/terminate-callback.case.ts';
import terminateGuestProperties from '../../../tools/node-parity-runner/cases/worker_threads/terminate-guest-properties.case.ts';
import terminateProxy from '../../../tools/node-parity-runner/cases/worker_threads/terminate-proxy.case.ts';
import terminateReferences from '../../../tools/node-parity-runner/cases/worker_threads/terminate-references.case.ts';
import unhandledRejections from '../../../tools/node-parity-runner/cases/worker_threads/unhandled-rejections-modes.case.ts';
import vitestPoolShape from '../../../tools/node-parity-runner/cases/worker_threads/vitest-pool-shape.case.ts';
import workerDataOrder from '../../../tools/node-parity-runner/cases/worker_threads/worker-data-construction-order.case.ts';
import type { ParityCase } from '../../../tools/node-parity-runner/src/types.ts';
import { workerErrorPrograms } from '../../browser-unit/fixtures/worker-error-programs.ts';
import { workerHandlePrograms } from '../../browser-unit/fixtures/worker-handle-keepalive-cases.ts';
import { workerPostMessagePrograms } from '../../browser-unit/fixtures/worker-post-message-programs.ts';

/** `node <entry>` in its own directory. */
export interface ThreadProgram {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** A difference that is not this route's: rifty's run, made from Node's. */
  readonly declared?: (node: ThreadRun) => ThreadRun;
}

export interface ThreadRun {
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const parity = (name: string, { code, setup }: ParityCase): ThreadProgram => ({
  name,
  entry: 'program.cjs',
  files: {
    'program.cjs': code,
    ...Object.fromEntries(
      Object.entries(setup?.files ?? {}).map(([path, content]) => [basename(path), `${content}`]),
    ),
  },
});

const own = (name: string, main: string, thread = ''): ThreadProgram => ({
  name,
  entry: 'main.cjs',
  files: { 'main.cjs': main, 'thread.cjs': thread },
});

/** Without isolation a synchronous child and a moved port are refused; `gaps` are pinned with it too. */
const LEFT_OUT = new Set([
  'patched-exit-exec-sync',
  'worker-post-transfer-port',
  'worker-error-gaps',
]);

const DECLARED: Readonly<Record<string, ThreadProgram['declared']>> = {
  // The warning's text for a source without a file; its exit code, 13, is in stdout.
  eval: (node) => ({ ...node, stderr: '' }),
  // An error that holds a SharedArrayBuffer: no clone of one without isolation, so its named gap.
  'worker-error-serializer': (node) => ({
    ...node,
    stdout: node.stdout.replace(
      /^sab-prop error .*$/m,
      'sab-prop error Error true [object Error] "NotImplementedError" "Not implemented: child_process.serialization.advanced.host-object (Node\'s serializer writes platform objects its own way)"  name|feature "NotImplementedError: Not implemented: child_process.serialization.advanced.host-object (Node\'s serializer writes platform objects its own way)"',
    ),
  }),
};

export const threadPrograms: readonly ThreadProgram[] = [
  parity('env-semantics', envSemantics),
  parity('eval', evalSource),
  parity('exec-argv-startup', execArgvStartup),
  parity('exec-argv-validation', execArgvValidation),
  parity('fatal-queued-timer', fatalQueuedTimer),
  parity('parent-event-surface', parentEventSurface),
  parity('parent-port-async-listener', parentPortAsyncListener),
  parity('parent-port-waiting', parentPortWaiting),
  parity('script-entry-contract', scriptEntryContract),
  parity('stdio-exit-order', stdioExitOrder),
  parity('stdio-streams', stdioStreams),
  parity('terminate-callback', terminateCallback),
  parity('terminate-guest-properties', terminateGuestProperties),
  parity('terminate-proxy', terminateProxy),
  parity('terminate-references', terminateReferences),
  parity('unhandled-rejections-modes', unhandledRejections),
  parity('vitest-pool-shape', vitestPoolShape),
  parity('worker-data-construction-order', workerDataOrder),
  ...workerHandlePrograms.map(({ name, main, files }) => ({
    name,
    entry: 'main.cjs',
    files: { ...files, 'main.cjs': main },
  })),
  ...[...workerErrorPrograms, ...workerPostMessagePrograms].map(({ name, files, argv }) => ({
    name,
    files,
    entry: argv.join(' '),
  })),
  own(
    'exit-in-a-thread-ends-the-thread',
    `const { Worker } = require('node:worker_threads');
const w = new Worker('./thread.cjs', { workerData: { pid: process.pid } });
w.on('message', (m) => console.log(m));
w.on('exit', (code) => { console.log('thread', code); setTimeout(() => { console.log('main lives'); process.exitCode = 3; }, 50); });
process.on('exit', (code) => console.log('main', code));
`,
    `const { parentPort, threadId, isMainThread, workerData } = require('node:worker_threads');
process.on('exit', (code) => console.log('thread listener', code));
parentPort.postMessage([threadId, isMainThread, process.pid === workerData.pid].join());
setInterval(() => {}, 1000);
process.exit(7);
`,
  ),
  own(
    'main-exit-ends-its-threads',
    `const { Worker } = require('node:worker_threads');
const w = new Worker('./thread.cjs');
w.on('message', () => { console.log('up'); process.exit(4); });
`,
    `require('node:worker_threads').parentPort.postMessage('up');
setTimeout(() => { require('node:fs').writeFileSync('late.txt', 'late'); console.log('late'); }, 300);
`,
  ),
  own(
    'terminate-mid-work',
    `const { Worker } = require('node:worker_threads');
const fs = require('node:fs');
const w = new Worker('./thread.cjs');
w.once('message', async () => {
  console.log('settled', await w.terminate());
  const seen = fs.readFileSync('count.txt', 'utf8');
  await new Promise((done) => setTimeout(done, 200));
  console.log('stopped', fs.readFileSync('count.txt', 'utf8') === seen, await w.terminate());
});
w.on('exit', (code) => console.log('exit', code));
`,
    `const fs = require('node:fs');
let n = 0;
fs.writeFileSync('count.txt', '0');
require('node:worker_threads').parentPort.postMessage('up');
for (;;) fs.writeFileSync('count.txt', String(++n));
`,
  ),
  own(
    'nested-thread-child-and-files',
    `const { Worker } = require('node:worker_threads');
const fs = require('node:fs');
fs.writeFileSync('from-main.txt', 'main');
const w = new Worker('./thread.cjs', { workerData: 1 });
w.on('message', (m) => console.log('main got', m));
w.on('exit', (code) => console.log('exit', code, fs.readFileSync('from-thread.txt', 'utf8')));
`,
    `const { Worker, workerData, parentPort } = require('node:worker_threads');
const { fork } = require('node:child_process');
if (workerData === 2) parentPort.postMessage('nested');
else if (process.send) process.send('child');
else {
  require('node:fs').writeFileSync('from-thread.txt', require('node:fs').readFileSync('from-main.txt', 'utf8') + '+thread');
  new Worker(__filename, { workerData: 2 }).on('message', (m) => {
    parentPort.postMessage(m);
    fork(__filename).on('message', (c) => parentPort.postMessage(c)).on('exit', (code) => parentPort.postMessage('child ' + code));
  });
}
`,
  ),
  {
    // main → C → its thread → D: C's signal reaches D, whose realm the thread's is.
    name: 'a-signal-to-a-child-of-a-thread',
    entry: 'main.cjs',
    files: {
      'main.cjs': `require('node:child_process').fork('./owner.cjs').on('exit', (code) => console.log('owner', code));`,
      'owner.cjs': `const { Worker } = require('node:worker_threads');
const w = new Worker('./thread.cjs');
w.on('message', (m) => {
  if (typeof m === 'number') console.log('sent', process.kill(m, 'SIGTERM'));
  else { console.log(m); w.terminate(); }
});
`,
      'thread.cjs': `const { parentPort } = require('node:worker_threads');
const child = require('node:child_process').fork('./child.cjs');
child.on('message', () => parentPort.postMessage(child.pid));
child.on('exit', (code, signal) => parentPort.postMessage('child ' + code + ' ' + signal));
`,
      'child.cjs': "process.send('up'); setInterval(() => {}, 1000);",
    },
  },
  own(
    'a-busy-creator-gets-everything',
    `const { Worker } = require('node:worker_threads');
const threads = [1, 2, 3].map((n) => new Worker('./thread.cjs', { workerData: n }));
const until = Date.now() + 1500;
while (Date.now() < until);
let sum = 0;
let ended = 0;
for (const w of threads) {
  w.on('message', (m) => { sum += m; });
  w.on('exit', (code) => { if (code === 0 && ++ended === 3) console.log('sum', sum); });
}
`,
    `const { parentPort, workerData } = require('node:worker_threads');
const text = require('node:fs').readFileSync(__filename, 'utf8');
for (let i = 0; i < 100; i++) parentPort.postMessage(workerData * (text.length > 0 ? 1 : 0));
`,
  ),
]
  .filter(({ name }) => !LEFT_OUT.has(name))
  .map((program) => {
    const declared = DECLARED[program.name];
    return declared === undefined ? program : { ...program, declared };
  });
