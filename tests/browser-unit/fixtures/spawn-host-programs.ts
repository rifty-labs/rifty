/** `spawn` children in every shape the host must start, reach and end (spawn-host.spec.ts). */
export const SPAWN_HOST = `const fs = require('node:fs');
const { fork, spawn, spawnSync } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const [, , role, arg] = process.argv;
const say = (text) => fs.writeSync(1, text + '\\n');
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
// Blocks this process: its event loop answers nobody meanwhile.
const until = (what) => { for (let i = 0; i < 160; i++) { if (what()) return true; pause(50); } return false; };
const child = (name, options, extra = '') => spawn(process.execPath, [__filename, name, extra], options);
const reads = (timeout) => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('held.db', { timeout });
  try { return db.prepare('PRAGMA integrity_check').get().integrity_check; } catch (error) { return error.message; } finally { db.close(); }
};
const piped = { stdio: ['pipe', 'pipe', 'inherit'] };
// What a child held (a SQLite lock) is free once it ended.
async function locks(names) {
  const { DatabaseSync } = require('node:sqlite');
  const table = new DatabaseSync('held.db');
  table.exec('CREATE TABLE t(v, pad); WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<20) INSERT INTO t SELECT v, zeroblob(3500) FROM n');
  table.close();
  const ended = (c) => new Promise((resolve) => c.once('exit', resolve));
  const rows = {
    exited: async () => { await ended(child('holds', { stdio: 'ignore' }, 'exit')); return reads(0); },
    drained: async () => { await ended(child('holds', { stdio: 'ignore' }, 'drain')); return reads(0); },
    // Ended by itself while this process is blocked, in each way Node has.
    ...Object.fromEntries(['SIGTERM', 'SIGKILL', 'throws'].map((how) => [how, async () => {
      const c = child('holds', { stdio: 'ignore' }, how);
      until(() => read('holding'));
      fs.rmSync('holding');
      const said = reads(3000);
      return said + ' ' + await new Promise((resolve) => c.once('exit', (...end) => resolve(end)));
    }])),
    killed: async () => {
      const c = child('holds', piped, 'stay');
      await new Promise((resolve) => c.stdout.once('data', resolve));
      c.kill('SIGKILL');
      return reads(1000);
    },
    blocked: async () => {
      const c = child('holds', { stdio: 'ignore' }, 'late');
      const said = spawnSync(process.execPath, [__filename, 'reader'], { encoding: 'utf8' }).stdout.trim();
      await ended(c);
      return said;
    },
    unborn: async () => {
      const c = child('born', { stdio: 'ignore' });
      c.kill('SIGKILL');
      spawnSync(process.execPath, [__filename, 'naps']);
      await ended(c);
      return read('born') || 'never ran';
    },
  };
  for (const name of names) {
    const seen = [];
    for (let i = 0; i < 5; i++) seen.push(await rows[name]());
    say(name + ' ' + seen);
  }
}
const roles = {
  idle() { say('up'); setInterval(() => {}, 1e6); },
  // A child killed, then its parent ends at once.
  killed() {
    const c = child('idle', piped);
    c.stdout.once('data', () => c.kill());
    c.once('close', (code, signal) => say(code + ' ' + signal));
  },
  // A wrapper (cross-env) of a program that exits beside its threads (vite build).
  exits() { child('threaded', { stdio: 'inherit' }).once('exit', (code) => process.exit(code)); },
  threaded() { new Worker('setInterval(() => {}, 1e6)', { eval: true }).once('online', () => process.exit(5)); },
  // Started, fed and answered by files while its parent never returns to its event loop.
  blocked() {
    fs.writeFileSync('given', 'file');
    const c = child('worker', piped);
    c.stdin.write('typed');
    say(until(() => read('made')) + ' ' + read('made'));
    child('drains', { stdio: 'ignore' });
    say('drained ' + until(() => read('drained')));
    c.stdout.on('data', (text) => say('then ' + text));
    c.once('close', (code) => say('closed ' + code));
  },
  worker() {
    const bytes = Buffer.alloc(5);
    fs.readSync(0, bytes, 0, 5, null);
    process.stdout.write('said');
    fs.writeFileSync('made', read('given') + ' ' + bytes);
    process.exitCode = 6;
    process.stdin.destroy();
  },
  drains() { fs.writeFileSync('drained', 'all ' + fs.readFileSync(0).length); },
  // Its child is signalled by another process while it is blocked.
  deaf() {
    const c = child('beats', { stdio: 'ignore' });
    child('sender', { stdio: 'inherit' }, String(c.pid));
    say('heard ' + until(() => read('heard')));
    say('stopped ' + until(() => { const at = read('beat'); pause(300); return read('beat') === at; }));
    c.once('exit', (code, signal) => say(code + ' ' + signal));
  },
  beats() {
    let n = 0;
    process.on('SIGUSR2', () => fs.writeFileSync('heard', 'yes'));
    setInterval(() => fs.writeFileSync('beat', String(++n)), 10);
  },
  sender() {
    until(() => read('beat'));
    process.kill(Number(arg), 'SIGUSR2');
    until(() => read('heard'));
    process.kill(Number(arg), 'SIGTERM');
  },
  // Its child hears of its own child's end while it waits for another one synchronously.
  waiting() {
    child('ended', { stdio: 'ignore' });
    process.exitCode = spawnSync(process.execPath, [__filename, 'asks'], { stdio: 'inherit' }).status;
  },
  ended() { child('nothing', { stdio: 'ignore' }).once('close', (code) => fs.writeFileSync('ended', 'code ' + code)); },
  nothing() {},
  asks() { say(until(() => read('ended')) + ' ' + read('ended')); },
  // What a child held (a database lock) is free once it ended, however that was; one killed before
  // it started never runs. Each reader asks at once, synchronously.
  locks: () => locks(['exited', 'drained', 'killed', 'blocked', 'unborn']),
  cuts: () => locks(['SIGTERM', 'SIGKILL', 'throws']),
  holds() {
    const { DatabaseSync } = require('node:sqlite');
    globalThis.held = new DatabaseSync('held.db');
    // More pages than the cache takes: the lock is the exclusive one.
    held.exec('PRAGMA cache_size=2; BEGIN IMMEDIATE; UPDATE t SET pad=randomblob(3500)');
    if (arg === 'exit') process.exit(0);
    if (arg === 'late') { fs.writeFileSync('holding', 'yes'); setTimeout(() => process.exit(0), 300); }
    if (arg === 'throws') { fs.writeFileSync('holding', 'yes'); throw new Error('expected'); }
    if (arg.startsWith('SIG')) { fs.writeFileSync('holding', 'yes'); process.kill(process.pid, arg); }
    if (arg === 'stay') { say('up'); setInterval(() => {}, 1e6); }
  },
  reader() { until(() => read('holding')); fs.rmSync('holding'); say(reads(3000)); },
  born() { fs.writeFileSync('born', 'ran'); },
  naps() { pause(500); },
  // Its thread's lines are out when it kills itself, its parent blocked: none is lost, 'close' comes.
  async suicides() {
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      const c = child('suicide', piped, signal);
      let text = '';
      c.stdout.on('data', (chunk) => { text += chunk; });
      until(() => read('written'));
      fs.rmSync('written');
      pause(300);
      say(await new Promise((resolve) => c.once('close', (...end) => resolve(text.length + ' ' + end))));
    }
  },
  suicide() {
    new Worker("const fs = require('fs'); for (let i = 0; i < 100; i++) fs.writeSync(1, 'x'); require('worker_threads').parentPort.postMessage('')", { eval: true })
      .once('message', () => { fs.writeFileSync('written', 'yes'); process.kill(process.pid, arg); });
  },
  // A runner that ends with its child: the signal it is sent is its end all the same.
  async wrapped() {
    for (const [signal, how] of [['SIGTERM', 'exits'], ['SIGKILL', 'exits'], ['SIGTERM', 'throws']]) {
      const c = child('wrapper', piped, how);
      await new Promise((resolve) => c.stdout.once('data', resolve));
      c.kill(signal);
      say(await new Promise((resolve) => c.once('exit', (...end) => resolve(String(end)))));
    }
  },
  wrapper() {
    child('kept', { stdio: ['pipe', 'inherit', 'inherit'] }).once('exit', () => {
      if (arg === 'throws') throw new Error('expected');
      process.exit(7);
    });
  },
  // Node ends a child, not its children: this one goes with its parent's pipe.
  kept() { say('up'); process.stdin.on('end', () => process.exit()).resume(); },
  // What a parent that blocks after \`end()\` has given its child: the bytes, not yet the end.
  async gives() {
    const c = child('takes', { stdio: ['pipe', 'inherit', 'inherit'] });
    c.stdin.end(Buffer.alloc(131072));
    say('bytes ' + until(() => read('taken')));
    pause(500);
    say('end ' + (read('ended') !== ''));
    await new Promise((resolve) => c.once('close', resolve));
    say('end ' + read('ended'));
    const cut = child('takes', { stdio: ['pipe', 'ignore', 'ignore'] });
    cut.stdin.write(Buffer.alloc(510000), (error) => say('cut ' + error?.code));
    cut.stdin.destroy();
    await new Promise((resolve) => cut.stdin.once('close', resolve));
    say('closed');
    await new Promise((resolve) => cut.once('close', resolve));
    // Small writes that found the pipe full, all of them there at the first read.
    const slow = child('late', { stdio: ['pipe', 'inherit', 'inherit'] });
    slow.stdin.write(Buffer.alloc(65537));
    for (let i = 0; i < 10000; i++) slow.stdin.write('x');
    slow.stdin.end();
    setTimeout(() => fs.writeFileSync('sent', 'yes'), 500);
    await new Promise((resolve) => slow.once('close', resolve));
    // The end under way holds the loop, though nothing else does.
    process.once('exit', () => say('exit'));
    const last = child('takes', { stdio: ['pipe', 'ignore', 'ignore'] });
    last.unref();
    last.stdin.end('x', () => say('finish'));
  },
  // Small writes, all there before the first read: one read has them, as a pipe's does.
  async joined() {
    const c = child('counts', { stdio: ['pipe', 'inherit', 'inherit'] });
    for (let i = 0; i < 100; i++) c.stdin.write('x');
    c.stdin.write('');
    setTimeout(() => fs.writeFileSync('sent', 'yes'), 500);
    await new Promise((resolve) => c.once('close', resolve));
  },
  counts() {
    until(() => read('sent'));
    const bytes = Buffer.alloc(65536);
    say('reads ' + [fs.readSync(0, bytes, 0, 3), fs.readSync(0, bytes)]);
  },
  late() { until(() => read('sent')); say('late ' + fs.readFileSync(0).length); },
  takes() {
    const bytes = Buffer.alloc(65536);
    let taken = 0;
    for (let n; (n = fs.readSync(0, bytes)); ) {
      taken += n;
      if (taken === 131072) fs.writeFileSync('taken', 'yes');
    }
    fs.writeFileSync('ended', 'after ' + taken);
  },
  // Its child gone: what \`child_process\` puts off by \`nextTick\` waits, but not once it is exiting.
  leaves() {
    const c = fork(__filename, ['left']);
    const late = (when) => (error) => say(when + ' ' + error?.code);
    c.once('disconnect', () => {
      c.send('x', late('disconnected'));
      say('sent');
    });
    process.once('exit', () => {
      c.send('x', late('exiting'));
      Promise.resolve().then(() => say('job'));
      say('exit');
    });
  },
  left() { process.disconnect(); },
  // The report of an uncaught error comes with the end, whatever else keeps the host.
  async reports() {
    fs.writeFileSync('big', Buffer.alloc(3e6));
    const load = [1, 2, 3, 4].map(() => child('loads', { stdio: ['ignore', 'pipe', 'inherit'] }));
    await Promise.all(load.map((c) => new Promise((resolve) => c.stdout.once('data', resolve))));
    const seen = {};
    for (let i = 0; i < 30; i++) {
      const c = child('fails', { stdio: ['ignore', 'ignore', 'pipe'] });
      let text = '';
      c.stderr.on('data', (chunk) => { text += chunk; });
      const end = await new Promise((resolve) => c.once('close', (...how) => resolve(how)));
      const line = end + ' ' + text.includes('Error: expected');
      seen[line] = (seen[line] || 0) + 1;
    }
    for (const c of load) c.kill('SIGKILL');
    say(JSON.stringify(seen));
  },
  loads() { say('up'); for (;;) fs.readFileSync('big'); },
  fails() { setTimeout(() => { throw new Error('expected'); }, 1); },
  tree() {
    const depth = Number(arg || 1);
    if (depth === 4) { say('leaf'); process.exit(5); }
    child('tree', { stdio: 'inherit' }, String(depth + 1)).once('close', (code) => { say(depth + ' ' + code); process.exit(code); });
  },
  live() {
    const depth = Number(arg || 1);
    if (depth === 4) return roles.idle();
    child('live', { stdio: 'inherit' }, String(depth + 1));
    setInterval(() => {}, 1e6);
  },
  // Its synchronous child takes its terminal, two processes down.
  inherits() { child('waits', { stdio: 'inherit' }).once('exit', (code) => process.exit(code)); },
  waits() { process.exit(spawnSync(process.execPath, [__filename, 'terminal'], { stdio: 'inherit' }).status); },
  terminal() {
    process.stdout.once('resize', () => { say('size ' + process.stdout.columns); process.exit(0); });
    process.stdin.once('data', (key) => say('read ' + String(key).trim()));
    say('ready');
  },
};
roles[role]();
`;

/** A server that logs through a pino transport, a thread; its parent blocks until it has, then ends it. */
export const PINO_SERVER = `const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const [, , role, stdio] = process.argv;
if (role === 'server') {
  const pino = require('pino');
  const transport = pino.transport({ target: 'pino/file' });
  const log = pino({ base: null, timestamp: false }, transport);
  // Its thread runs, takes the lines, then writes them.
  transport.once('ready', () => {
    for (let i = 0; i < 3; i += 1) log.info('line ' + i);
    transport.flush(() => setTimeout(fs.writeFileSync, 500, 'logged', ''));
  });
  setInterval(() => {}, 1000);
} else if (role === 'client') {
  setTimeout(process.exit, 20_000, 1);
  setInterval(() => fs.existsSync('logged') && process.exit(), 20);
} else {
  fs.rmSync('logged', { force: true });
  const server = spawn(process.execPath, [__filename, 'server'], { stdio: ['ignore', stdio, 'inherit'] });
  server.stdout?.on('data', (chunk) => process.stdout.write(chunk));
  server.on('close', (code, signal) => console.log('close', code, signal));
  execSync('node server.cjs client');
  server.kill();
}
`;
