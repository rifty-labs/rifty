import type { ParityCase } from '../../src/types.ts';
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  drainCapMs: 25000,
  cwd: '/project',
  setup: {
    files: {
      'project/leaf.js': `process.on('SIGTERM',()=>{console.log('term');setTimeout(()=>{console.log('done');process.exit(3)},50)});console.log(process.pid);setInterval(()=>{},1000);`,
      'project/solo.js': `
require('node:child_process').exec('node brief.js; echo after', { timeout: 1200 }, (e, out) => console.log(e.killed, out.trim()));`,
      'project/brief.js': `console.log('up'); setTimeout(() => {}, 9000);`,
      'project/main.js': `
const { spawn, exec, execFile } = require('node:child_process');
const line = 'node leaf.js; echo after';
const alive = (pid) => { try { return process.kill(pid, 0); } catch (e) { return e.code; } };
const gone = async (pid) => { for (let i = 0; i < 200 && alive(pid) === true; i++) await new Promise((r) => setTimeout(r, 20)); return alive(pid); };
const bySpawn = (name, options, end) => new Promise((done) => {
  const log = []; const child = spawn(line, { shell: true, ...options }); let pid;
  child.on('error', (e) => log.push('error ' + e.name));
  child.on('exit', (...a) => { log.push('exit ' + a.join()); setTimeout(() => { log.push('lives ' + alive(pid)); process.kill(pid); }, 150); });
  child.on('close', (...a) => { log.push('close ' + a.join()); console.log(name, child.killed, log.join(' | ')); done(); });
  child.stdout.on('data', (d) => { if (!pid) { pid = Number(d); end(child); } else log.push(String(d).trim()); });
});
const byExec = (name, start) => new Promise((done) => {
  const log = [];
  start(async (e, out) => { const pid = Number(out); const l = alive(pid);
    log.push(e && [e.name, e.killed, e.code, e.signal].join(), out.trim() === String(pid), 'lives ' + l);
    if (l === true) process.kill(pid); log.push(await gone(pid)); console.log(name, log.join(' | ')); done(); });
});
(async () => {
  await bySpawn('kill', {}, (c) => c.kill());
  await bySpawn('SIGKILL', {}, (c) => c.kill('SIGKILL'));
  await bySpawn('timeout', { timeout: 1500 }, () => {});
  const stop = new AbortController();
  await bySpawn('abort', { signal: stop.signal }, () => stop.abort());
  await byExec('exec timeout', (cb) => exec(line, { timeout: 1500 }, cb));
  await byExec('execFile timeout', (cb) => execFile('/bin/sh', ['-c', line], { timeout: 1500 }, cb));
  const s2 = new AbortController();
  await byExec('exec abort', (cb) => { exec(line, { signal: s2.signal }, cb); setTimeout(() => s2.abort(), 1500); });
  // The parent holds no pipe: 'close' comes with 'exit'.
  for (const stdio of ['ignore', 'inherit']) await new Promise((done) => {
    const child = spawn('node brief.js; echo after', { shell: true, stdio });
    const kids = () => new Promise((r) => { let o = ''; const ps = spawn('ps', ['-o', 'pid', '--no-headers', '--ppid', child.pid]); ps.stdout.on('data', (d) => { o += d; }); ps.on('close', () => r(Number(o))); });
    const log = [];
    setTimeout(async () => {
      const pid = await kids(); child.kill();
      child.on('exit', (...a) => log.push('exit ' + a.join()));
      child.on('close', (...a) => { log.push('close ' + a.join(), 'lives ' + alive(pid)); process.kill(pid); done(console.log(stdio, log.join(' | '))); });
    }, 1200);
  });
  const start = Date.now();
  const solo = spawn('node', ['solo.js']);
  let said = ''; solo.stdout.on('data', (d) => { said += d; });
  solo.on('exit', (code) => console.log('solo', said.trim(), code, Date.now() - start < 6000));
})();`,
    },
  },
  code: "require('node:child_process').spawn('node', ['main.js'], { cwd: process.cwd(), stdio: ['ignore','inherit','inherit'] });",
};
export default c;
