import { syncChildCase } from '../../src/sync-child-case.ts';

/**
 * A program that replaces `ChildProcess.prototype.spawn` and `process.binding('spawn_sync').spawn`, as nyc
 * does, sees every child of its own with Node's options and starts it with what it leaves in them.
 */
export default syncChildCase(
  `
const cp = require('child_process'); const { ChildProcess } = cp; const N = process.execPath;
const text = (v) => (v === N ? 'NODE' : v);
const shown = (o) => [Object.keys(o).join(), text(o.file), JSON.stringify(o.args.map(text)), o.cwd && 'cwd', o.detached, o.shell].join(' | ');
const own = ChildProcess.prototype.spawn; const binding = process.binding('spawn_sync'); const ownSync = binding.spawn;
console.log(own.name, own.length, Object.hasOwn(own, 'prototype'), Object.hasOwn(ownSync, 'prototype'), ownSync.name, ownSync.length, Object.keys(binding).join(), Object.getOwnPropertyDescriptor(ChildProcess.prototype, 'spawn').enumerable);
ChildProcess.prototype.spawn = function (o) { console.log('async', shown(o), o.envPairs.includes('GIVEN=1')); o.envPairs.push('ADDED=1'); const r = own.call(this, o); console.log('answer', r, this.spawnargs === o.args); return r; };
binding.spawn = function (o) {
  console.log('sync', shown(o), JSON.stringify(o.stdio.map(({ input, ...s }) => ({ ...s, input: input && String(input) }))), o.timeout, o.maxBuffer, o.killSignal);
  o.envPairs.push('ADDED=2'); const r = ownSync.call(this, o); console.log('result', Object.keys(r).join(), r.error, r.status, r.signal, r.output && r.output.map((x) => x && x.length).join()); return r; };
const t = (n, f) => { try { console.log(n, f()); } catch (e) { console.log(n, e.code, e.message.split('\\n')[0]); } };
t('spawnSync', () => String(cp.spawnSync(N, ['say.js', 'a'], { env: { ...process.env, GIVEN: 1 } }).stdout));
t('encoding', () => cp.spawnSync(N, ['say.js'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).stdout);
t('execFileSync', () => String(cp.execFileSync(N, ['say.js', 'b'], { cwd: process.cwd(), timeout: 9000 })));
t('execSync', () => String(cp.execSync('echo $ADDED', { killSignal: 'SIGKILL' })));
t('input', () => String(cp.spawnSync(N, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'in' }).stdout));
t('input read once', () => { let asked = 0; const r = cp.spawnSync(N, ['-e', 'process.stdin.pipe(process.stdout)'], { get input() { return asked++ ? '' : 'payload'; } }); return asked + String(r.stdout); });
const kept = binding.spawn;
binding.spawn = function (o) { o.stdio[1].type = 'ignore'; o.encoding = 'utf8'; return ownSync.call(this, o); };
t('changed stdio', () => { const r = cp.spawnSync(N, ['-e', 'console.log(1); console.error(2)']); return JSON.stringify([r.stdout, r.stderr]); });
binding.spawn = function (o) { o.stdio[1].fd = require('fs').openSync('out.txt', 'w'); return ownSync.call(this, o); };
t('changed fd', () => { cp.spawnSync(N, ['-e', 'console.log(1)'], { stdio: ['ignore', 'inherit', 'ignore'] }); return JSON.stringify(require('fs').readFileSync('out.txt', 'utf8')); });
for (const change of [{ type: 'pipe', readable: false, writable: true }, { type: 'ignore' }, { fd: 2 }]) {
  binding.spawn = function (o) { Object.assign(o.stdio[1], change); return ownSync.call(this, o); };
  t('inherit changed', () => { const { output } = cp.spawnSync(N, ['-e', 'console.log("child")'], { stdio: ['ignore', 'inherit', 'inherit'] }); return JSON.stringify([change, output.map((x) => x && String(x))]); });
}
binding.spawn = kept;
t('options read once', () => { const n = {}; const once = (all) => Object.defineProperties({}, Object.fromEntries(Object.entries(all).map(([key, value]) => [key, { enumerable: true, get() { n[key] = (n[key] ?? 0) + 1; return value; } }])));
  cp.spawnSync(N, ['-e', '0'], once({ cwd: '.', env: {}, stdio: 'ignore', timeout: 9000 })); cp.spawn('nope', once({ argv0: 'x', shell: false, detached: false })).on('error', () => {}); return JSON.stringify(n); });
t('missing', () => { const r = cp.spawnSync('nope', ['x']); return [Object.keys(r).join(), r.error.message, r.error.errno, r.error.spawnargs, r.pid].join(' | '); });
const run = (n, c) => new Promise((ok) => { let out = ''; c.stdout?.on('data', (d) => { out += d; }); c.on('message', (m) => console.log(n, m)); c.on('error', (e) => console.log(n, e.code, e.spawnargs)); c.on('close', (code) => { console.log(n, code, out.trim(), text(c.spawnfile), JSON.stringify(c.spawnargs.map(text))); ok(); }); });
(async () => {
  await run('spawn', cp.spawn(N, ['say.js', 'c'], { env: { ...process.env, GIVEN: 1 } }));
  await run('exec', cp.exec('echo $ADDED')); await run('execFile', cp.execFile(N, ['say.js', 'd'])); await run('shell', cp.spawn('echo $ADDED', { shell: true })); await run('missing', cp.spawn('nope', ['x']));
  const spawned = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (o) { console.log('fork', text(o.file), JSON.stringify(o.args.map(text)), o.stdio); o.envPairs.push('ADDED=3'); return own.call(this, o); };
  await run('fork', cp.fork('./say.js', ['e'], { silent: true }));
  ChildProcess.prototype.spawn = function (o) { o.args = [o.args[0], './say.js', 'other']; return own.call(this, o); };
  await run('changed', cp.spawn(N, ['-e', '0']));
  ChildProcess.prototype.spawn = function (o) { console.log('not started', this.spawnfile, this.exitCode, this.signalCode, this.pid); };
  cp.spawn(N, ['say.js']);
  ChildProcess.prototype.spawn = own;
  const child = new ChildProcess(); console.log(Object.keys(child).includes('pid'), child.spawn({ file: N, args: [N, 'say.js', 'g'], envPairs: ['ADDED=9'] }), child.pid > 0); await run('instance', child);
  for (const o of [undefined, {}, { file: 1 }, { file: N, args: 'x' }]) t('refused', () => new ChildProcess().spawn(o));
})();`,
  {
    setup: {
      files: {
        'say.js':
          "console.log(process.env.ADDED, process.argv.slice(2).join());\nprocess.send?.('up');\n",
      },
    },
    expectedPhysicalWorkers: 12,
  },
);
