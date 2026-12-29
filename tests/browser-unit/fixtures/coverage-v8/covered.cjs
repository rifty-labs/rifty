const mode = process.argv[2];
function f(x) {
  return x ? 1 : 2;
}
f(1);
const { NODE_V8_COVERAGE: dir } = process.env;
if (dir !== require('node:path').resolve('cov')) console.log('not absolute', dir);
if (mode === 'child') {
  const { spawnSync } = require('node:child_process');
  process.stdout.write(spawnSync(process.execPath, ['pick.cjs'], { env: {} }).stdout);
}
// Coverage turned off for a child stays off behind a shell, and in a synchronous one.
if (mode === 'child off') {
  const { exec, spawnSync } = require('node:child_process');
  const env = { PATH: process.env.PATH, NODE_V8_COVERAGE: undefined };
  exec('node pick.cjs', { env }, (error, out) => console.log(error, out));
  process.stdout.write(spawnSync('node', ['pick.cjs'], { env }).stdout);
}
if (mode === 'thread') new (require('node:worker_threads').Worker)('./pick.cjs');
if (mode === 'thread without')
  new (require('node:worker_threads').Worker)('./pick.cjs', { env: {} });
if (mode === 'exit') process.exit(3);
if (mode === 'throw') throw new Error('x');
if (mode === 'reject') Promise.reject(new Error('y'));
if (mode === 'reallyExit') process.reallyExit(4);
if (mode === 'take') {
  const v8 = require('node:v8');
  // Node writes two of one millisecond over each other.
  const later = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  console.log(v8.takeCoverage());
  f();
  later();
  v8.takeCoverage();
  f(0);
  later();
}
// Of a signal it sends itself, once every listener has heard it.
if (mode === 'signal') {
  process.once('SIGTERM', () => {
    f();
    process.kill(process.pid, 'SIGTERM');
  });
  process.kill(process.pid, 'SIGTERM');
  setTimeout(() => {}, 5000);
}
if (mode === 'abort') process.abort();
// What a test leaves behind.
if (mode === 'replaced') {
  Date.now = () => {
    throw new Error('stubbed');
  };
  JSON.stringify = () => 'stubbed';
  for (const name of ['Date', 'performance', 'TextEncoder']) globalThis[name] = undefined;
}
if (mode === 'delete') process.env.NODE_V8_COVERAGE = undefined;
if (mode === 'on exit') {
  process.on('exit', () => {
    f();
    require('./pick.cjs');
  });
}
