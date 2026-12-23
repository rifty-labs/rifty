// ADR-0629: the guest's CPU readings in a realm, a worker_threads Worker and a child process.
// Each line prints `[availableParallelism, cpus().length, navigator.hardwareConcurrency]`.
export const READ =
  "const os=require('node:os');const read=()=>[os.availableParallelism(),os.cpus().length,navigator.hardwareConcurrency];";

/** A program: its readings, a child's, and the child's own readings. */
export const CHILD_PROBE = `${READ}
const { spawn } = require('node:child_process');
const child = spawn('node', ['child.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
let out = '';
child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
child.on('close', (code) => {
  if (code !== 0) throw Error('child exited ' + code);
  console.log(JSON.stringify({ main: read(), child: JSON.parse(out) }));
});`;

export const CHILD = `${READ}console.log(JSON.stringify(read()));`;

/** The same with a worker_threads Worker in the program and in its child. */
export const THREAD_PROBE = `${READ}
const { Worker } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const thread = () =>
  new Promise((resolve, reject) => {
    const worker = new Worker('./thread.cjs');
    worker.once('message', resolve);
    worker.once('error', reject);
  });
const child = () =>
  new Promise((resolve, reject) => {
    const proc = spawn('node', ['thread-child.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    proc.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    proc.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(Error('child ' + code))));
  });
(async () => console.log(JSON.stringify({ main: read(), thread: await thread(), child: await child() })))();`;

export const THREAD = `${READ}require('node:worker_threads').parentPort.postMessage(read());`;

export const THREAD_CHILD = `${READ}
const { Worker } = require('node:worker_threads');
const worker = new Worker('./thread.cjs');
worker.once('message', (thread) => console.log(JSON.stringify({ main: read(), thread })));`;
