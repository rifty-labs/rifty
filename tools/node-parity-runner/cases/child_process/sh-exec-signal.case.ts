import type { ParityCase } from '../../src/types.ts';

/**
 * After `exec` the program is the `sh` it was started by: a signal is its own, and its end is the
 * end. So it is for the program `env` starts, and `timeout` passes the signal on. A program under a killed `sh` reads the end of the stdin its parent has let go.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  drainCapMs: 25000,
  cwd: '/project',
  setup: {
    files: {
      'project/plain.js': `console.log('up'); setInterval(() => {}, 1000);`,
      'project/caught.js': `
let told = false; // timeout signals its program and its group
process.on('SIGTERM', () => { if (told) return; told = true; console.log('term'); setTimeout(() => process.exit(Number(process.env.CODE ?? 5)), 50); });
console.log('up'); setInterval(() => {}, 1000);`,
      'project/eof.js': `
process.stdin.resume(); process.stdin.on('end', () => { console.log('eof'); process.exit(); });
console.log('up'); setInterval(() => {}, 1000);`,
      'project/brief.js': `console.log('up'); setTimeout(() => {}, 3000);`,
      'project/exec.sh': 'exec node plain.js\n',
      'project/last.sh': 'node self.js\n',
      'project/self.js': `console.log('up'); setTimeout(() => process.kill(process.pid), 300);`,
      'project/main.js': `
const { spawn, exec, spawnSync } = require('node:child_process');
const run = (line, signal, args) => new Promise((done) => {
  const log = []; const child = args ? spawn(line, args) : spawn(line, { shell: true });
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
  await run('exec sh -c "node eof.js; echo after"', 'SIGTERM');
  await run('env', 'SIGTERM', ['CODE=6', 'node', 'caught.js']);
  await run('env', 'SIGTERM', ['node', 'plain.js']);
  await run('sh', 'SIGTERM', ['exec.sh']);
  await run('sh', 'SIGKILL', ['exec.sh']);
  await run('sh', 0, ['last.sh']);
  await run('exec env CODE=6 node caught.js', 'SIGTERM');
  // GNU's status is the program's, uutils' is 143.
  await run('env', 'SIGTERM', ['CODE=143', 'timeout', '20', 'node', 'caught.js']);
  await run('CODE=143 exec timeout 20 node caught.js', 'SIGTERM');
  const failed = await new Promise((done) => exec('exec node plain.js', { timeout: 1500 }, (e, out) => done([e.killed, e.signal, out.trim()])));
  console.log('exec', ...failed);
  const { status, signal, error, stdout } = spawnSync('exec node caught.js', { shell: true, timeout: 1500 });
  console.log('spawnSync', status, signal, error?.code, String(stdout).trim());
  const start = Date.now();
  const nested = spawnSync('exec sh -c "node brief.js; echo after"', { shell: true, timeout: 1000 });
  console.log('nested', nested.signal, nested.error?.code, Date.now() - start < 2500);
})();`,
    },
  },
  code: "require('node:child_process').spawn('node', ['main.js'], { cwd: process.cwd(), stdio: ['ignore','inherit','inherit'] });",
};
export default c;
