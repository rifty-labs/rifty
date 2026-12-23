import type { NodeFileProgram } from './node-file-programs.ts';

// A `worker_threads` thread runs in a realm of its creator's host, not inside its creator (ADR-0647):
// what its creator's wait, its creator's end and the processes the thread itself starts see of that.

const NESTED_WAIT = `const { Worker, isMainThread, workerData } = require('node:worker_threads');
const depth = isMainThread ? 0 : workerData.depth;
const cell = isMainThread ? new Int32Array(new SharedArrayBuffer(4)) : workerData.cell;
if (depth < 3) {
  new Worker(__filename, { workerData: { depth: depth + 1, cell } });
  const woken = Atomics.wait(cell, 0, 0, 30_000);
  if (isMainThread) console.log(woken);
} else {
  Atomics.store(cell, 0, require('node:fs').readFileSync(__filename).length);
  Atomics.notify(cell, 0);
}
`;

const NESTED_END = `const { Worker, isMainThread, workerData } = require('node:worker_threads');
const role = isMainThread ? 'main' : workerData.role;
const cell = isMainThread ? new Int32Array(new SharedArrayBuffer(4)) : workerData.cell;
if (role === 'inner') setInterval(() => Atomics.add(cell, 0, 1), 5);
if (role === 'outer') new Worker(__filename, { workerData: { role: 'inner', cell } });
if (role === 'main') {
  const outer = new Worker(__filename, { workerData: { role: 'outer', cell } });
  outer.on('exit', (code) => {
    console.log('exit', code);
    setTimeout(() => {
      const seen = cell[0];
      setTimeout(() => console.log('inner stopped', cell[0] === seen), 300);
    }, 300);
  });
  const started = setInterval(() => {
    if (cell[0] === 0) return;
    clearInterval(started);
    outer.terminate();
  }, 5);
}
`;

const EXIT_WHILE_STARTING = `const { Worker, isMainThread } = require('node:worker_threads');
if (isMainThread) {
  for (let i = 0; i < 4; i++) new Worker(__filename);
  process.exit(7);
}
setInterval(() => {}, 1e6);
`;

const EXIT_BESIDE_SPINNING = `const { Worker, isMainThread, workerData } = require('node:worker_threads');
if (!isMainThread) for (;;) Atomics.add(workerData, 0, 1);
const cell = new Int32Array(new SharedArrayBuffer(4));
new Worker(__filename, { workerData: cell });
while (Atomics.load(cell, 0) === 0);
console.log('ran');
process.exit(7);
`;

const THREAD_CHILD = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { spawn } = require('node:child_process');
if (isMainThread) {
  const thread = new Worker(__filename);
  thread.on('message', ({ pid, port }) => {
    const stop = () => process.kill(pid, 'SIGTERM');
    if (!port) return stop();
    require('node:http').get({ host: '127.0.0.1', port }, (res) => {
      res.setEncoding('utf8').on('data', (body) => console.log('served', body)).on('end', stop);
    });
  });
  thread.on('exit', (code) => console.log('thread exit', code));
} else {
  const run = (script) => new Promise((done) => {
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', (chunk) => parentPort.postMessage({ pid: child.pid, port: Number(chunk) }));
    child.on('close', (code, signal) => { console.log(script, code, signal); done(); });
  });
  run('idle.js').then(() => run('listens.js')).then(() => run('server.js'));
}
`;

export const workerThreadHostPrograms: readonly NodeFileProgram[] = [
  {
    name: 'worker-threads-wait-through-nested-workers',
    files: { 'main.js': NESTED_WAIT },
    argv: ['main.js'],
    nodeStdout: 'ok\n',
  },
  {
    name: 'worker-threads-terminate-ends-nested-worker',
    files: { 'main.js': NESTED_END },
    argv: ['main.js'],
    nodeStdout: 'exit 1\ninner stopped true\n',
  },
  {
    name: 'worker-threads-exit-while-workers-start',
    files: { 'main.js': EXIT_WHILE_STARTING },
    argv: ['main.js'],
    nodeStdout: '',
  },
  {
    name: 'worker-threads-exit-beside-spinning-worker',
    files: { 'main.js': EXIT_BESIDE_SPINNING },
    argv: ['main.js'],
    nodeStdout: 'ran\n',
  },
  {
    // The signal and the port pass the root's table on their way to and from the thread's realm.
    name: 'worker-threads-child-of-a-thread',
    files: {
      'main.js': THREAD_CHILD,
      'idle.js': `process.stdout.write('0');\nsetInterval(() => {}, 1e6);\n`,
      'listens.js': `process.on('SIGTERM', () => process.exit(5));\nprocess.stdout.write('0');\nsetInterval(() => {}, 1e6);\n`,
      'server.js': `const server = require('node:http').createServer((_, res) => res.end('hello'));\nserver.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port)));\n`,
    },
    argv: ['main.js'],
    nodeStdout:
      'idle.js null SIGTERM\nlistens.js 5 null\nserved hello\nserver.js null SIGTERM\nthread exit 0\n',
  },
];
