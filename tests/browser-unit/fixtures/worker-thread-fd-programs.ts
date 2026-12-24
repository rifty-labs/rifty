import { WASI_GUEST_JS } from '../../../tools/node-parity-runner/cases/wasi/guest.ts';
import type { NodeFileProgram } from './node-file-programs.ts';

// A thread's `fs.write` to fd 1/2 is its process's output, whatever its creator's loop does.

/** The creator blocks in `'exit'` until the thread has written, then ends: what pino does. */
export const FD_AT_EXIT = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const fs = require('node:fs');
if (isMainThread) {
  const [how, end] = process.argv.slice(2);
  const state = new Int32Array(new SharedArrayBuffer(8));
  const thread = new Worker(__filename, { workerData: { state, how } });
  thread.on('message', () => {
    thread.unref();
    console.log('main 1');
    if (end === 'exit') process.exit(3);
    if (end === 'throw') throw new Error('boom');
  });
  process.on('exit', () => {
    fs.writeSync(1, 'main 2\\n');
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0);
    console.log('main 3', Atomics.wait(state, 1, 0, 10_000) !== 'timed-out');
  });
} else {
  const { state, how } = workerData;
  const done = () => { Atomics.store(state, 1, 1); Atomics.notify(state, 1); };
  parentPort.postMessage('ready');
  Atomics.wait(state, 0, 0);
  if (how === 'write') fs.write(1, 'thread write\\n', () => { fs.writeSync(2, 'thread 2\\n'); done(); });
  else { fs.writeSync(1, 'thread writeSync\\n'); fs.writeSync(2, 'thread 2\\n'); done(); }
}
`;

/** Lines of the main thread and two threads, each written when the one before says so. */
const ORDER = `const { Worker, isMainThread, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const turn = isMainThread ? new Int32Array(new SharedArrayBuffer(4)) : workerData.turn;
const me = isMainThread ? 0 : workerData.me;
if (isMainThread) for (const n of [1, 2]) new Worker(__filename, { workerData: { turn, me: n } });
for (let i = me; i < 60; i += 3) {
  for (let at; (at = Atomics.load(turn, 0)) !== i; ) Atomics.wait(turn, 0, at);
  if (me === 0 && i % 2) process.stdout.write(i + ' ');
  else fs.writeSync(1, i + ' ');
  Atomics.store(turn, 0, i + 1);
  Atomics.notify(turn, 0);
}
`;

const CAPTURE = `const { Worker, isMainThread } = require('node:worker_threads');
if (isMainThread) {
  const thread = new Worker(__filename, { stdout: true, stderr: true });
  const got = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) thread[name].on('data', (chunk) => { got[name] += chunk; });
  thread.on('exit', () => console.log(JSON.stringify(got)));
} else {
  const fs = require('node:fs');
  console.log('console');
  process.stderr.write('stream\\n');
  fs.writeSync(1, 'fd 1\\n');
  fs.writeSync(2, 'fd 2\\n');
}
`;

// The captured stderr has Node's ExperimentalWarning too: only what must not be there is printed.
const WASI_CAPTURE = `const { Worker, isMainThread } = require('node:worker_threads');
if (isMainThread) {
  const thread = new Worker(__filename, { stdout: true, stderr: true });
  let got = '';
  for (const name of ['stdout', 'stderr']) thread[name].on('data', (chunk) => { got += chunk; });
  thread.on('exit', () => console.log('captured', got.includes('guest')));
} else {
  ${WASI_GUEST_JS}
  const text = (s) => [...new TextEncoder().encode(s)];
  runGuest({}, [{ write: 1, bytes: text('guest 1\\n') }, { write: 2, bytes: text('guest 2\\n') }]);
}
`;

// The reader is the realm that serves the child's thread. Its listener throws on every chunk, the
// main thread's and the thread's behind them: each error is its own, no writer waits for it.
const READER_THROWS = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const LINES = Array.from({ length: 50 }, (_, i) => 'main ' + i + '\\n');
if (!isMainThread) {
  parentPort.postMessage('ready');
  Atomics.wait(workerData, 0, 0);
  fs.writeSync(1, 'thread\\n');
} else if (process.argv[2]) {
  const state = new Int32Array(new SharedArrayBuffer(4));
  new Worker(__filename, { workerData: state }).on('message', () => {
    for (const line of LINES) fs.writeSync(1, line);
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0);
  });
} else {
  let got = '';
  let caught = 0;
  process.on('uncaughtException', (error) => { if (caught++ === 0) console.log('caught', error.message); });
  const child = require('node:child_process').spawn(process.execPath, [__filename, 'child']);
  child.stdout.on('data', (chunk) => {
    if (got === '') {
      process.nextTick(() => console.log('tick'));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
    got += chunk;
    throw new Error('reader');
  });
  const hung = setTimeout(() => child.kill(), 20_000);
  child.on('close', (code, signal) => {
    clearTimeout(hung);
    console.log(got === LINES.join('') + 'thread\\n', code, signal);
  });
}
`;

/** The same reader, on the report of a child's crash: no thread. */
const CRASH_READER_THROWS = `if (process.argv[2]) setTimeout(() => { throw new Error('boom'); }, 1);
else {
  let caught = 0;
  process.on('uncaughtException', (error) => { if (caught++ === 0) console.log('caught', error.message); });
  const child = require('node:child_process').spawn(process.execPath, [__filename, 'child']);
  child.stderr.on('data', () => { throw new Error('reader'); });
  const hung = setTimeout(() => { console.log('no close'); process.exit(9); }, 20_000);
  child.on('close', (code, signal) => { clearTimeout(hung); console.log('close', code, signal); });
}
`;

const atExit = (how: 'write' | 'writeSync', end?: 'exit' | 'throw'): NodeFileProgram => ({
  name: `worker-thread-fd-${how}-while-creator-ends${end === undefined ? '' : `-${end}`}`,
  files: { 'main.js': FD_AT_EXIT },
  argv: ['main.js', how, ...(end === undefined ? [] : [end])],
  nodeStdout: `main 1\nmain 2\nthread ${how}\nmain 3 true\n`,
});

export const workerThreadFdPrograms: readonly NodeFileProgram[] = [
  atExit('write'),
  atExit('writeSync'),
  atExit('write', 'exit'),
  atExit('writeSync', 'throw'),
  {
    name: 'worker-thread-fd-order-with-main-thread',
    files: { 'main.js': ORDER },
    argv: ['main.js'],
    nodeStdout: `${Array.from({ length: 60 }, (_, i) => i).join(' ')} `,
  },
  {
    name: 'worker-thread-fd-past-captured-streams',
    files: { 'main.js': CAPTURE },
    argv: ['main.js'],
    nodeStdout: 'fd 1\n{"stdout":"console\\n","stderr":"stream\\n"}\n',
  },
  {
    name: 'worker-thread-fd-wasi-past-captured-streams',
    files: { 'main.js': WASI_CAPTURE },
    argv: ['main.js'],
    nodeStdout: 'guest 1\ncaptured false\n',
  },
  {
    name: 'worker-thread-fd-reader-throws',
    files: { 'main.js': READER_THROWS },
    argv: ['main.js'],
    nodeStdout: 'caught reader\ntick\ntrue 0 null\n',
  },
  {
    name: 'child-crash-report-reader-throws',
    files: { 'main.js': CRASH_READER_THROWS },
    argv: ['main.js'],
    nodeStdout: 'caught reader\nclose 1 null\n',
  },
];
