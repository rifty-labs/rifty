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

/** A thread that ends (argv) while its creator is blocked, and a Worker its queued work asks for. */
export const THREAD_STARTS_LATE = `const { Worker, isMainThread, workerData } = require('node:worker_threads');
const fs = require('node:fs');
if (isMainThread) {
  const cell = new Int32Array(new SharedArrayBuffer(8));
  const how = process.argv[2];
  const thread = new Worker(__filename, { workerData: { cell, how } });
  thread.on('error', (error) => console.log('error', error.message));
  thread.on('exit', (code) => console.log('exit', code));
  Atomics.wait(cell, 0, 0, 20_000);
  Atomics.wait(cell, 1, 0, 3_000);
  console.log('ended', cell[0], 'late thread ran', cell[1], fs.existsSync(how + '.txt'));
} else if (workerData.late) {
  fs.writeFileSync(workerData.how + '.txt', 'late');
  Atomics.store(workerData.cell, 1, 1);
  Atomics.notify(workerData.cell, 1);
} else {
  const { cell, how } = workerData;
  const start = () => new Worker(__filename, { workerData: { cell, how, late: true } });
  process.once('exit', () => {
    Atomics.store(cell, 0, 1);
    Atomics.notify(cell, 0);
    if (how === 'return') queueMicrotask(start);
  });
  const end = () => {
    if (how === 'return') { process.exitCode = 5; return; }
    queueMicrotask(start);
    if (how === 'throw') throw new Error('boom');
    process.exit(7);
  };
  // rifty's exit() returns, and queued work runs, only in a realm that has had a child process.
  if (how === 'exit') require('node:child_process').spawn(process.execPath, ['-e', '0']).on('close', end);
  else setTimeout(end, 0);
}
`;

/**
 * Every way an end starts × depth × the main thread idle or blocked. main → 1 → 2 → 3, each thread
 * ticking (with a sync `fs` call) in its cell. `node ends.cjs`: thread `at` ends by `how`; it and the
 * ones below must stop, the ones above go on, and its creator gets its events. `node ends.cjs <how>
 * <mode>`: the process ends, by its own hand or, after `up`, by the caller's.
 */
export const THREAD_ENDS = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const GO = 4;
const pause = new Int32Array(new SharedArrayBuffer(4));
const start = (depth, plan) => new Worker(__filename, { workerData: { depth, plan } });
if (!isMainThread) {
  const { depth, plan } = workerData;
  const { how, at, cell } = plan;
  const child = depth < 3 ? start(depth + 1, plan) : undefined;
  if (depth + 1 === at) child
    .on('error', (error) => parentPort.postMessage('error ' + error.message))
    .on('exit', (code) => parentPort.postMessage('exit ' + code));
  const ticking = setInterval(() => {
    fs.statSync(__filename);
    Atomics.add(cell, depth, 1);
    if (Atomics.load(cell, GO) === 0) return;
    if (depth === at - 1 && how === 'terminate') { Atomics.store(cell, GO, 0); child.terminate(); }
    if (depth !== at) return;
    if (how === 'exit') process.exit(7);
    if (how === 'throw') throw new Error('boom');
    if (how === 'kill') process.kill(process.pid, 'SIGTERM');
    if (how === 'return') { clearInterval(ticking); child.unref(); }
  }, 5);
} else {
  // Blocked: no task of the main thread runs from the threads' start to the verdict.
  const wait = (mode, ms) => mode === 'blocked'
    ? void Atomics.wait(pause, 0, 0, ms) : new Promise((done) => setTimeout(done, ms));
  const until = async (mode, seen) => {
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      if (seen()) return true;
      const step = wait(mode, 10);
      if (step) await step;
    }
    return false;
  };
  const begin = (how, at) => {
    const cell = new Int32Array(new SharedArrayBuffer(20));
    return { cell, first: start(1, { how, at, cell }) };
  };
  const ticks = (cell) => [1, 2, 3].map((depth) => Atomics.load(cell, depth));
  const one = async (how, at, mode) => {
    const { cell, first } = begin(how, at);
    const events = [];
    const ended = new Promise((done) => {
      const see = (event) => { events.push(event); if (event.startsWith('exit')) done(); };
      if (at === 2) first.on('message', see);
      else first.on('error', (error) => see('error ' + error.message)).on('exit', (code) => see('exit ' + code));
    });
    const up = until(mode, () => ticks(cell).every((n) => n > 0));
    if (mode === 'idle') await up;
    if (how === 'terminate' && at === 1) first.terminate();
    else Atomics.store(cell, GO, 1);
    let last = ticks(cell);
    let since = Date.now();
    const stopped = until(mode, () => {
      const now = ticks(cell);
      if (now.some((n, i) => i + 1 >= at && n !== last[i])) { last = now; since = Date.now(); }
      return Date.now() - since > 400;
    });
    if (mode === 'idle') await stopped;
    const then = ticks(cell);
    const above = until(mode, () => ticks(cell).every((n, i) => i + 1 >= at || n > then[i]));
    const verdict = [how, 'at', at, mode, 'stopped', await stopped, 'above go on', await above];
    await ended;
    await first.terminate();
    console.log(...verdict, events.join(', '));
  };
  const [how, mode] = process.argv.slice(2);
  if (how === undefined) (async () => {
    for (const mode of ['idle', 'blocked'])
      for (const at of [1, 2])
        for (const how of ['return', 'throw', 'exit', 'terminate']) await one(how, at, mode);
  })();
  else {
    const { cell, first } = begin(how, 1);
    const end = () => {
      fs.writeSync(1, 'up\\n');
      if (how === 'kill') Atomics.store(cell, GO, 1);
      if (mode === 'blocked') Atomics.wait(pause, 0, 0);
      if (how === 'exit') process.exit(7);
      if (how === 'throw') throw new Error('boom');
      if (how === 'signal') process.kill(process.pid, 'SIGTERM');
      if (how === 'return') first.unref();
    };
    const up = until(mode, () => ticks(cell).every((n) => n > 0));
    if (mode === 'blocked') end();
    else up.then(() => setTimeout(end));
  }
}
`;

/** `node refused.cjs <1|2> <idle|blocked>`: thread or nested thread `bad` does not start; main waits or not. */
export const THREAD_REFUSED = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const [at, mode] = process.argv.slice(2);
const { role, cell } = workerData ?? { role: 'main', cell: new Int32Array(new SharedArrayBuffer(4)) };
const start = (role) => new Worker(__filename, { workerData: { role, cell } });
const create = (say) => {
  const good = start('good');
  good.once('message', () => {
    const events = [];
    start('bad').on('error', (error) => events.push('error ' + error.message)).on('exit', (code) => {
      good.once('message', (reply) => {
        say([...events, 'exit ' + code, 'sibling ' + reply].join(', '));
        good.terminate();
      });
      good.postMessage('pong');
    });
    if (isMainThread && mode === 'blocked') Atomics.wait(cell, 0, 0, 500);
  });
};
if (role === 'good') parentPort.on('message', (message) => parentPort.postMessage(message)).postMessage('up');
else if (role === 'creator') create((line) => {
  parentPort.postMessage(line);
  Atomics.store(cell, 0, 1);
  Atomics.notify(cell, 0);
});
else if (role === 'main') {
  if (at === '1') create(console.log);
  else {
    start('creator').on('message', (line) => console.log(line));
    if (mode === 'blocked') console.log(Atomics.wait(cell, 0, 0, 20_000));
  }
}
`;

/** `node killer.cjs <signal> <mode>`: the process and its threads are ended by the parent, which ends too. */
export const THREAD_ENDS_KILLER = `const { spawn } = require('node:child_process');
const [signal, mode] = process.argv.slice(2);
const child = spawn(process.execPath, ['ends.cjs', 'hold', mode], { stdio: ['ignore', 'pipe', 'inherit'] });
child.stdout.once('data', () => child.kill(signal));
child.on('close', (...outcome) => console.log(...outcome));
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

/**
 * What a thread holds, and what is left of it when the program learns of its end: an SQLite lock, a
 * listening port, writes to a file, a store in shared memory it waits to make. `<how> <rounds>`;
 * depth 1: the thread is another thread's, which ends. `now`: asked in the same task as
 * `terminate()`, where Node promises nothing yet.
 */
export const THREAD_HOLDS = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const http = require('node:http');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const dbs = {};
const HOLD = {
  lock: (up, name) => { dbs[name] = new DatabaseSync(name); dbs[name].exec('BEGIN IMMEDIATE'); up(); },
  port: (up, name, cell, port) => http.createServer(() => {}).listen(port, up),
  writes: (up, name) => {
    let n = 0;
    setInterval(() => { for (let i = 0; i < 20; i++) fs.writeFileSync(name, String(n++)); }, 0);
    setTimeout(up, 20);
  },
  memory: (up, name, cell) => {
    Atomics.waitAsync(cell, 0, 0).value.then(() => Atomics.store(cell, 1, 1));
    up();
  },
};
const FREE = {
  lock: (name) => { try { dbs[name].exec('BEGIN IMMEDIATE; ROLLBACK'); return true; } catch { return false; } },
  port: (name, cell, port) => new Promise((done) => {
    const server = http.createServer(() => {}).on('error', () => done(false));
    server.listen(port, () => server.close(() => done(true)));
  }),
  writes: async (name) => {
    const at = fs.readFileSync(name, 'utf8');
    await pause(60);
    return fs.readFileSync(name, 'utf8') === at;
  },
  memory: async (name, cell) => {
    Atomics.store(cell, 0, 1);
    Atomics.notify(cell, 0);
    await pause(60);
    return cell[1] === 0;
  },
};
// One of its own: a listen(0) port is not claimed across realms.
const freePort = () => new Promise((done) => {
  const server = http.createServer(() => {}).listen(0, () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const [, , how, rounds, held, file, claimed] = process.argv;
if (!isMainThread) {
  const { depth, what, name, cell, port } = workerData;
  const up = () => parentPort.postMessage('up');
  parentPort.on('message', (end) => {
    if (end === 'exit') process.exit(3);
    throw new Error('boom');
  });
  if (depth === 0) HOLD[what](up, name, cell, port);
  else new Worker(__filename, { workerData: { ...workerData, depth: 0 } }).on('message', up);
} else if (held) {
  const workerData = { depth: 0, what: held, name: file, port: Number(claimed) };
  new Worker(__filename, { workerData }).on('message', () => {
    console.log('up');
    if (how === 'exit') process.exit(4);
  });
} else {
  // The two that can be asked about beforehand.
  const notHeld = async (what, name, port) =>
    (what === 'lock' || what === 'port') && await FREE[what](name, null, port);
  const held = { thread: async (what, depth, name, port) => {
    const cell = new Int32Array(new SharedArrayBuffer(8));
    const thread = new Worker(__filename, { workerData: { depth, what, name, cell, port } });
    let failed;
    const exited = new Promise((done) => thread.on('error', (e) => { failed = e; }).on('exit', done));
    const started = new Promise((done) => thread.once('message', () => done(true)));
    // Said, not waited for: a thread that ended never says 'up'.
    if (!await Promise.race([started, exited.then(() => false)])) {
      console.log(what, depth, 'ended before up:', failed?.message);
      return false;
    }
    if (await notHeld(what, name, port)) {
      console.log(what, depth, 'taken while the thread holds it');
      return false;
    }
    if (how === 'now') {
      thread.terminate();
      const free = await FREE[what](name, cell, port);
      await exited;
      return free;
    }
    if (how === 'terminate') await thread.terminate();
    else { thread.postMessage(how); await exited; }
    return FREE[what](name, cell, port);
  }, process: async (what, depth, name, port) => {
    const child = require('node:child_process').spawn(process.execPath,
      [__filename, how.slice(8), '1', what, name, port], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.on('data', () => { if (how === 'process-kill') child.kill('SIGKILL'); });
    await new Promise((done) => child.on('close', done));
    return FREE[what](name, null, port);
  } };
  const kind = how.startsWith('process') ? 'process' : 'thread';
  const cells = [];
  for (const depth of kind === 'thread' ? [0, 1] : [0])
    for (const what of kind === 'thread' ? ['lock', 'port', 'writes', 'memory'] : ['lock', 'port', 'writes'])
      cells.push([what, depth]);
  Promise.all(cells.map(async ([what, depth]) => {
    const name = [how, what, depth].join('-');
    if (what === 'lock') dbs[name] = new DatabaseSync(name);
    const port = await freePort();
    let free = 0;
    for (let i = 0; i < Number(rounds); i++) if (await held[kind](what, depth, name, port)) free++;
    return what + ' ' + depth + ' free ' + free + ' of ' + rounds;
  })).then((lines) => { console.log(lines.join('\\n')); process.exit(); });
}
`;

/** A parent in SQLite's busy wait on a lock that a thread of its child holds until `terminate()`. */
export const BUSY_PARENT = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
if (!isMainThread) {
  globalThis.db = new DatabaseSync('busy.db');
  globalThis.db.exec('BEGIN IMMEDIATE');
  parentPort.on('message', () => {});
  parentPort.postMessage('up');
} else if (process.argv[2]) {
  const thread = new Worker(__filename);
  thread.on('message', () => { console.log('up'); setTimeout(() => thread.terminate(), 400); });
} else {
  const db = new DatabaseSync('busy.db', { timeout: 15000 });
  const child = require('node:child_process').spawn(process.execPath, [__filename, 'child'], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout.once('data', () => {
    try { db.exec('BEGIN IMMEDIATE; ROLLBACK'); console.log('got the lock'); } catch (error) { console.log(error.message); }
  });
  child.on('close', (code) => console.log('close', code));
}
`;

/** A parent in SQLite's busy wait for a lock its child gives back on a new thread's message. */
export const BUSY_PARENT_NEW_THREAD = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
if (!isMainThread) {
  parentPort.postMessage(1);
} else if (process.argv[2] === 'child') {
  // The waiting parent holds SHARED for a moment at each try: COMMIT without a timeout throws then.
  const db = new DatabaseSync('start.db', { timeout: 6000 });
  db.exec('BEGIN IMMEDIATE');
  console.log('held');
  setTimeout(() => new Worker(__filename).once('message', () => db.exec('COMMIT')), 300);
} else {
  const db = new DatabaseSync('start.db', { timeout: 6000 });
  const child = require('node:child_process').spawn(process.execPath, [__filename, 'child'], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout.once('data', () => {
    try { db.exec('BEGIN IMMEDIATE; ROLLBACK'); console.log('got the lock'); } catch (error) { console.log(error.message); }
  });
  child.on('close', (code) => console.log('close', code));
}
`;

/** A parent in `execSync` of a client; what the server it spawned does before it answers. */
export const BLOCKED_PARENT = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { spawn, execSync } = require('node:child_process');
const http = require('node:http');
const [, , role, port, path] = process.argv;
const start = {
  '/eval': () => new Worker("require('node:worker_threads').parentPort.postMessage(1)", { eval: true }),
  '/file': () => new Worker(__filename),
};
if (!isMainThread) {
  parentPort.on('message', () => process.exit(3));
  parentPort.postMessage('up');
} else if (role === 'server') {
  const thread = new Worker(__filename);
  const server = http.createServer((request, response) => {
    if (request.url === '/fs') require('node:fs').readdirSync('.');
    if (request.url === '/terminate') thread.terminate();
    if (request.url in start) return start[request.url]().once('message', () => response.end('answered'));
    if (request.url !== '/exit') return response.end('answered');
    thread.on('exit', () => response.end('answered')).postMessage('exit');
  });
  thread.once('message', () => server.listen(0, () => console.log(String(server.address().port))));
} else if (role === 'client') {
  const end = (line) => { console.log(line); process.exit(); };
  http.get({ host: '127.0.0.1', port, path }, () => end('answered'));
  setTimeout(end, 3500, 'no answer');
} else {
  const paths = ['/', '/fs', '/terminate', '/exit', '/eval', '/file'];
  const next = () => {
    const path = paths.shift();
    if (path === undefined) return;
    const server = spawn(process.execPath, [__filename, 'server'], { stdio: ['ignore', 'pipe', 'inherit'] });
    server.on('exit', next).stdout.once('data', (port) => {
      const line = ['node', 'blocked.cjs', 'client', String(port).trim(), path].join(' ');
      console.log(path, execSync(line).toString().trim());
      server.kill('SIGKILL');
    });
  };
  next();
}
`;
