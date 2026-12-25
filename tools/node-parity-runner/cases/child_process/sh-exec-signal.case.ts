import type { ParityCase } from '../../src/types.ts';

/**
 * After `exec` the program is the `sh` it was started by: a signal is its own, and its end is the
 * end. A program under a killed `sh` reads the end of the stdin its parent has let go.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  drainCapMs: 25000,
  cwd: '/project',
  setup: {
    files: {
      'project/plain.js': `console.log('up'); setInterval(() => {}, 1000);`,
      'project/caught.js': `
process.on('SIGTERM', () => { console.log('term'); setTimeout(() => process.exit(5), 50); });
console.log('up'); setInterval(() => {}, 1000);`,
      'project/eof.js': `
process.stdin.resume(); process.stdin.on('end', () => { console.log('eof'); process.exit(); });
console.log('up'); setInterval(() => {}, 1000);`,
      'project/main.js': `
const { spawn, exec, spawnSync } = require('node:child_process');
const run = (line, signal) => new Promise((done) => {
  const log = []; const child = spawn(line, { shell: true });
  child.stdout.on('data', (d) => { log.push(String(d).trim()); if (log.length === 1) log.push(child.kill(signal)); });
  child.on('exit', (...a) => log.push('exit ' + a.join()));
  child.on('close', (...a) => { console.log(line, signal, log.join(' | '), 'close ' + a.join()); done(); });
});
(async () => {
  await run('exec node plain.js', 'SIGTERM');
  await run('exec node plain.js', 'SIGKILL');
  await run('exec node caught.js', 'SIGTERM');
  await run('true; exec node caught.js 2>err.log', 'SIGTERM');
  await run('exec sh -c "exec node caught.js"', 'SIGTERM');
  await run('node eof.js; echo after', 'SIGTERM');
  const failed = await new Promise((done) => exec('exec node plain.js', { timeout: 1500 }, (e, out) => done([e.killed, e.signal, out.trim()])));
  console.log('exec', ...failed);
  const { status, signal, error, stdout } = spawnSync('exec node caught.js', { shell: true, timeout: 1500 });
  console.log('spawnSync', status, signal, error?.code, String(stdout).trim());
})();`,
    },
  },
  code: "require('node:child_process').spawn('node', ['main.js'], { cwd: process.cwd(), stdio: ['ignore','inherit','inherit'] });",
};
export default c;
