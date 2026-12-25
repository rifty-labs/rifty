import { readFileSync } from 'node:fs';
import type { NodeFileProgram } from './node-file-programs.ts';

// Unit runtime-js/next-tick-order-as-node: `process.nextTick` against promise jobs. Node v24.16.0
// (`lib/internal/process/task_queues.js`, `src/api/callback.cc`): when a callback of a loop turn
// returns, its ticks run before its microtasks, then microtasks, repeated until both are empty
// (and unhandled rejections are processed in that loop); a tick queued inside a microtask runs only
// once the microtask queue is empty. `node` below: every row 300/300 alone + 304/304 under load
// (16 parallel + 8 CPU burners); the throwing-tick row races in Node (258/300) and is not here; an
// unhandled rejection against a queued callback is `runtime-js/late-unhandled-rejection-drain`'s
// (browser hosts) and `runtime-js/node-eval-unhandled-rejection-timing`'s (isolate, `node -e`).
// Rows printing at `'exit'` see nothing that runs after it; that is only safe at a natural exit
// (the loop has drained). Rows where work can run after the print point (`exit()`, an `'exit'`
// listener) print each value at once (`direct`) and write `witness.txt`, read back after the run.
// Each host's carrier pins rifty's order beside Node's and goes red when a row becomes Node's:
// `tools/node-parity-runner/cases/process/next-tick-order.test.ts` (in-process),
// `packages/isolate-host/tests/next-tick-order.test.ts`, the node-file rows (Workbench, SDK).

export interface NextTickOrderProgram {
  readonly name: string;
  /** Logs with `log(s)`: the header prints every logged value, comma-joined, at `'exit'`. */
  readonly body: string;
  /** Node's printed line (a `direct` row: its lines, comma-joined). */
  readonly node: string;
  /** `log` prints at once, one line per value. */
  readonly direct?: true;
  /** Node's `witness.txt` after the run (the body writes it). */
  readonly nodeWitness?: string;
}

export const NEXT_TICK_HEADER =
  "const out = []; const log = (s) => out.push(s); process.on('exit', () => console.log(out.join(',')));\n";
export const NEXT_TICK_DIRECT_HEADER = 'const log = (s) => console.log(s);\n';

/** A program's whole source: its header, then its body. */
export const nextTickSource = (p: NextTickOrderProgram): string =>
  (p.direct ? NEXT_TICK_DIRECT_HEADER : NEXT_TICK_HEADER) + p.body;

/** Its printed values comma-joined, either header. */
export const nextTickLine = (stdout: string): string => stdout.trim().split('\n').join(',');

export const nextTickOrderPrograms: readonly NextTickOrderProgram[] = [
  {
    name: 'top-tick-first',
    body: "process.nextTick(() => log('t')); Promise.resolve().then(() => log('p'));\n",
    node: 't,p',
  },
  {
    name: 'top-then-first',
    body: "Promise.resolve().then(() => log('p')); queueMicrotask(() => log('q')); process.nextTick(() => log('t'));\n",
    node: 't,p,q',
  },
  {
    name: 'top-microtask-first',
    body: "queueMicrotask(() => log('q'));\n(async () => {\n  await null;\n  log('a');\n})();\nprocess.nextTick(() => log('t'));\n",
    node: 't,q,a',
  },
  {
    name: 'in-tick',
    body: "process.nextTick(() => { log('t1'); Promise.resolve().then(() => log('p')); process.nextTick(() => log('t2')); });\n",
    node: 't1,t2,p',
  },
  {
    name: 'in-promise-job',
    body: "Promise.resolve().then(() => { log('p1'); process.nextTick(() => log('t')); Promise.resolve().then(() => log('p2')).then(() => log('p3')); });\n",
    node: 'p1,p2,p3,t',
  },
  {
    // The `then` patch drains ticks at a then-callback's start: one queued before the tick too.
    name: 'then-before-tick',
    body: "Promise.resolve().then(() => { log('p1'); Promise.resolve().then(() => log('p2')); process.nextTick(() => log('t')); });\n",
    node: 'p1,p2,t',
  },
  {
    name: 'finally-tick',
    body: "Promise.resolve().finally(() => { log('f'); process.nextTick(() => log('t')); }).then(() => log('after'));\nPromise.resolve().then(() => log('p1')).then(() => log('p2')).then(() => log('p3'));\n",
    node: 'f,p1,p2,p3,after,t',
  },
  {
    name: 'thenable-tick',
    body: "const thenable = { then(resolve) { log('then'); process.nextTick(() => log('t')); resolve(); } };\nPromise.resolve(thenable).then(() => log('a'));\nPromise.resolve().then(() => log('p1')).then(() => log('p2')).then(() => log('p3'));\n",
    node: 'then,p1,a,p2,p3,t',
  },
  {
    name: 'in-queue-microtask',
    body: "queueMicrotask(() => { log('q1'); process.nextTick(() => log('t')); queueMicrotask(() => { log('q2'); queueMicrotask(() => log('q3')); }); });\n",
    node: 'q1,q2,q3,t',
  },
  {
    name: 'after-await',
    body: "(async () => { await null; log('a1'); process.nextTick(() => log('t')); await null; log('a2'); await null; log('a3'); })();\n",
    node: 'a1,a2,a3,t',
  },
  {
    name: 'async-iterator',
    body: "async function* gen() { yield 'a'; yield 'b'; }\n(async () => { for await (const v of gen()) { log('it' + v); process.nextTick(() => log('tick' + v)); Promise.resolve().then(() => log('p' + v)); } log('end'); })();\n",
    node: 'ita,pa,itb,pb,end,ticka,tickb',
  },
  {
    name: 'timer',
    body: "setTimeout(() => { log('A'); process.nextTick(() => log('tA')); Promise.resolve().then(() => log('pA')); }, 0);\nsetTimeout(() => { log('B'); process.nextTick(() => log('tB')); Promise.resolve().then(() => log('pB')); }, 0);\n",
    node: 'A,tA,pA,B,tB,pB',
  },
  {
    name: 'immediate',
    body: "setImmediate(() => { log('A'); Promise.resolve().then(() => log('pA')); process.nextTick(() => log('tA')); });\nsetImmediate(() => { log('B'); Promise.resolve().then(() => log('pB')); process.nextTick(() => log('tB')); });\n",
    node: 'A,tA,pA,B,tB,pB',
  },
  {
    name: 'fs-callback',
    body: "require('fs').stat('.', () => { log('cb'); Promise.resolve().then(() => log('p')); process.nextTick(() => log('t')); });\n",
    node: 'cb,t,p',
  },
  {
    name: 'fs-promise',
    body: "require('fs').promises.stat('.').then(() => { log('cb'); process.nextTick(() => log('t')); Promise.resolve().then(() => log('p')); });\n",
    node: 'cb,p,t',
  },
  {
    name: 'nested',
    body: "process.nextTick(() => { log('t1'); Promise.resolve().then(() => { log('p1'); process.nextTick(() => { log('t2'); Promise.resolve().then(() => log('p2')); }); Promise.resolve().then(() => log('p1b')); }); });\nPromise.resolve().then(() => log('p0'));\n",
    node: 't1,p0,p1,p1b,t2,p2',
  },
  {
    name: 'args',
    body: "process.nextTick(function () { log(arguments.length + ':' + [...arguments].join('/') + ':' + (this === globalThis)); }, 'x', 2, undefined);\n",
    node: '3:x/2/:true',
  },
  {
    name: 'exit-in-tick',
    direct: true,
    body: "const fs = require('fs');\nfs.writeFileSync('witness.txt', 'before');\nprocess.on('exit', () => log('exit'));\nprocess.nextTick(() => { log('t1'); process.exit(0); log('after-exit'); });\nprocess.nextTick(() => { log('t2'); fs.appendFileSync('witness.txt', ',t2'); });\nPromise.resolve().then(() => { log('p'); fs.appendFileSync('witness.txt', ',p'); });\n",
    node: 't1,exit',
    nodeWitness: 'before',
  },
  {
    name: 'tick-in-exit-listener',
    direct: true,
    // The tick stats a relative path. Since PR #486 no host queues it (Node's `_exiting` rule); before,
    // on the no-COI SDK it ran after the command and its throw failed it
    // (distribution/no-coi-exit-listener-tick-crash, closed 2026-12-24).
    body: "process.on('exit', () => {\n  log('exit');\n  process.nextTick(() => {\n    log('tick-in-exit');\n    require('node:fs').statSync('.');\n    log('stat-ok');\n  });\n});\n",
    node: 'exit',
  },
  // A resume tick cannot request more data before the rest of this promise
  // job's microtasks have pushed EOF (R2). A read hook is the control.
  ...[false, true].map((read) => ({
    name: read ? 'paused-read' : 'paused-no-read',
    body: `
      const { Readable } = require('node:stream');
      (async () => {
        await Promise.resolve();
        const r = new Readable({ objectMode: true, ${read ? 'read() {}' : ''} });
        r.on('data', n => log(n));
        r.on('error', e => log(e.code));
        r.on('end', () => log('end'));
        r.on('close', () => log('close'));
        r.push(1);
        r.push(2);
        r.pause();
        await new Promise(resolve => queueMicrotask(resolve));
        r.push(3);
        await new Promise(resolve => queueMicrotask(resolve));
        r.resume();
        r.push(null);
      })();
    `,
    node: '1,2,3,end,close',
  })),
  {
    name: 'review-map',
    body: "const { Readable } = require('stream');\n(async () => { for (let i = 0; i < 12; i++) { await null; log('c' + i); } })();\nReadable.from([1, 2]).map((x) => { log('m' + x); return x; }).toArray().then((r) => log('done' + r));\n",
    node: 'c0,c1,m1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,m2,done1,2',
  },
  {
    name: 'review-pipeline',
    body: "const { Readable, Writable } = require('stream');\nconst { pipeline } = require('stream/promises');\n(async () => { for (let i = 0; i < 12; i++) { await null; log('c' + i); } })();\npipeline(Readable.from(['x']), new Writable({ write(c, e, cb) { log('got'); cb(); } })).then(() => log('done'));\n",
    node: 'got,c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,done',
  },
  {
    name: 'review-for-await',
    body: "const { Readable } = require('stream');\n(async () => { for await (const v of Readable.from(['a', 'b'])) { log('it' + v); process.nextTick(() => log('tick' + v + 'A')); Promise.resolve().then(() => log('p' + v + 'A')); } log('end'); })();\n",
    node: 'ita,paA,itb,pbA,tickaA,tickbA,end',
  },
  {
    name: 'promise-surface',
    body: "const then = Promise.prototype.then;\nconst d = Object.getOwnPropertyDescriptor(Promise.prototype, 'then');\nlog('name=' + then.name);\nlog('length=' + then.length);\nlog('native=' + /\\{\\s*\\[native code\\]\\s*\\}$/.test(Function.prototype.toString.call(then)));\nlog('desc=' + [d.writable, d.enumerable, d.configurable].join('/'));\nclass Sub extends Promise {}\nlog('species=' + (Sub.resolve(1).then(() => {}) instanceof Sub));\ntry { then.call({}, () => {}); } catch (e) { log('receiver=' + e.constructor.name + ':' + e.message); }\nlet frames = '';\nPromise.resolve().then(function cbFrame() { frames = new Error().stack.split('\\n').slice(1, 3).filter((l) => !l.includes('(node:')).map((l) => l.trim().split(' ')[1]).join('>'); });\nsetTimeout(() => log('frames=' + frames), 0);\n",
    node: 'name=then,length=2,native=true,desc=true/false/true,species=true,receiver=TypeError:Method Promise.prototype.then called on incompatible receiver #<Object>,frames=cbFrame',
  },
  {
    name: 'then-surface',
    body: "const then = Promise.prototype.then;\nlog('ownPrototype=' + Object.hasOwn(then, 'prototype'));\ntry { new then(); } catch (e) { log('new=' + e.constructor.name + ':' + e.message); }\n",
    node: 'ownPrototype=false,new=TypeError:then is not a constructor',
  },
  {
    name: 'replaced-queue-microtask',
    body: "const qm = globalThis.queueMicrotask;\nglobalThis.queueMicrotask = (fn) => { log('guest-qm'); qm(fn); };\nprocess.nextTick(() => log('t'));\nPromise.resolve().then(() => log('p'));\n",
    node: 't,p',
  },
];

/** ES module top level: module evaluation is itself a promise job, so the tick waits for `p`. */
export const NEXT_TICK_ESM_TOP = `${NEXT_TICK_HEADER}process.nextTick(() => log('t')); Promise.resolve().then(() => log('p'));\n`;

const RUN_IN = (kind: 'worker' | 'child') => `const path = require('path');
${kind === 'worker' ? "const { Worker } = require('worker_threads');" : "const { spawn } = require('child_process');"}
const files = ['top-tick-first.js', 'in-promise-job.js', 'after-await.js', 'timer.js'];
(async () => {
  const res = [];
  for (const f of files) {
    res.push(await new Promise((ok) => {
      const w = ${kind === 'worker' ? 'new Worker(path.join(__dirname, f), { stdout: true })' : "spawn(process.execPath, [path.join(__dirname, f)], { stdio: ['ignore', 'pipe', 'inherit'] })"};
      let s = '';
      w.stdout.setEncoding('utf8').on('data', (c) => { s += c; });
      w.on('${kind === 'worker' ? 'exit' : 'close'}', () => ok(f.replace('.js', '') + '=' + s.trim()));
    }));
  }
  console.log(res.join(' '));
})();
`;

const source = (name: string): string => {
  const program = nextTickOrderPrograms.find((p) => p.name === name);
  if (program === undefined) throw new Error(`no next-tick program ${name}`);
  return nextTickSource(program);
};

const recorded = (p: NextTickOrderProgram): string =>
  `${p.direct ? p.node.split(',').join('\n') : p.node}\n${p.nodeWitness === undefined ? '' : `witness=${p.nodeWitness}\n`}`;

/** A server's events are ticks in Node: they keep their place among the program's own. */
const SERVER_EVENTS = `const log = [];
const servers = ['node:http', 'node:net'].map((id) => require(id).createServer());
const step = (run) => new Promise((next) => { run(); process.nextTick(() => log.push('tick')); setTimeout(next, 20); });
(async () => {
  for (const server of servers) {
    await step(() => server.listen(0, () => log.push('listening')));
    await step(() => server.close(() => log.push('close')));
  }
  console.log(log.join());
  process.exit(0);
})();
`;

/** A tick holds no loop: `'beforeExit'` comes once, or again after what the tick started. */
const beforeExitPrograms = [
  {
    name: 'direct',
    body: "let n = 0;\nprocess.on('beforeExit', () => {\n  console.log('beforeExit');\n  if (n++ > 3) process.exit(9);\n  process.nextTick(() => console.log('t'));\n  Promise.resolve().then(() => console.log('p'));\n});\n",
    node: 'beforeExit\nt\np\n',
  },
  {
    name: 'after-await',
    body: "let n = 0;\nprocess.on('beforeExit', async () => {\n  console.log('beforeExit');\n  if (n++ > 3) process.exit(9);\n  await null;\n  process.nextTick(() => console.log('t'));\n});\n",
    node: 'beforeExit\nt\n',
  },
  {
    name: 'tick-starts-work',
    body: "let n = 0;\nprocess.on('beforeExit', async () => {\n  console.log('beforeExit');\n  if (n++) return;\n  await null;\n  process.nextTick(() => setImmediate(() => console.log('immediate')));\n});\n",
    node: 'beforeExit\nimmediate\nbeforeExit\n',
  },
] as const;

/** `t`, `p`: a tick and a promise job of a listener that then throws; `U`: `'uncaughtException'`. */
const THROWING_LISTENERS = `const http = require('node:http');
let log = [];
process.on('uncaughtException', () => log.push('U'));
const threw = (name) => {
  log = [name];
  const mine = log;
  process.nextTick(() => mine.push('t'));
  Promise.resolve().then(() => mine.push('p'));
  setTimeout(() => console.log(mine.join(' ')), 20);
  throw new Error(name);
};
const get = (server) => http.get({ port: server.address().port, agent: false }, (response) => {
  response.resume().on('end', () => server.close());
});
const first = http.createServer((_request, response) => setTimeout(() => response.end(), 40));
first.on('connection', () => threw('connection'));
first.listen(0, () => get(first));
first.on('close', () => {
  const second = http.createServer((_request, response) => {
    setTimeout(() => response.end(), 40);
    threw('request');
  });
  second.listen(0, () => get(second));
});
process.once('beforeExit', () => threw('beforeExit'));
`;

const LOOP_ENTRIES = readFileSync(new URL('./loop-entries.cjs', import.meta.url), 'utf8');

/** A `FileHandle`'s streams: its reads and writes are promises, so Node itself emits what they bring in a promise job, with no turn open. */
const FILE_HANDLE_STREAMS = `const { open } = require('node:fs/promises');
const seen = {};
const pair = (name) => {
  if (seen[name]) return;
  const at = (seen[name] = []);
  process.nextTick(() => at.push('t'));
  Promise.resolve().then(() => at.push('p'));
};
const hear = (stream, name, events) => new Promise((done) => {
  for (const event of events) stream.on(event, () => pair(name + ' ' + event));
  stream.on('close', () => setTimeout(done, 5));
});
(async () => {
  const out = (await open('out.txt', 'w')).createWriteStream();
  const written = hear(out, 'write', ['drain', 'finish', 'close']);
  out.on('drain', () => out.end('z'));
  out.write('one\\n' + 'y'.repeat(100000), () => pair('write callback'));
  await written;
  await hear((await open('out.txt')).createReadStream(), 'read', ['data', 'end', 'close']);
  await hear((await open('out.txt')).readLines(), 'lines', ['line', 'close']);
  for (const name of Object.keys(seen).sort()) console.log(name + ': ' + seen[name]);
})();
`;

/** Started by `Module.runMain()` in a promise job: the ticks that wait are not run inside that call. */
const NEXT_TICK_RUN_MAIN =
  "Promise.resolve().then(() => console.log('p')); process.nextTick(() => console.log('t')); console.log('main');\n";

/** `node main.js` rows of the node-file carrier (Workbench, SDK): `next-tick-<name>`. */
export const nextTickNodeFilePrograms: readonly NodeFileProgram[] = [
  ...nextTickOrderPrograms.map((p) => ({
    name: `next-tick-${p.name}`,
    files: { 'main.js': nextTickSource(p) },
    argv: ['main.js'],
    ...(p.nodeWitness === undefined ? {} : { witness: 'witness.txt' }),
    nodeStdout: recorded(p),
  })),
  {
    name: 'next-tick-esm-top',
    files: { 'main.mjs': NEXT_TICK_ESM_TOP },
    argv: ['main.mjs'],
    nodeStdout: 'p,t\n',
  },
  {
    name: 'next-tick-run-main',
    files: {
      'main.js': `(async () => {
  await null;
  process.nextTick(() => console.log('wt'));
  Promise.resolve().then(() => console.log('wp'));
  process.argv[1] = require('node:path').resolve('body.mjs');
  require('node:module').runMain();
  console.log('after');
})();
`,
      'body.mjs': NEXT_TICK_RUN_MAIN,
    },
    argv: ['main.js'],
    nodeStdout: 'after\nwp\nmain\np\nwt\nt\n',
  },
  {
    name: 'next-tick-file-handle-streams',
    files: { 'main.js': FILE_HANDLE_STREAMS },
    argv: ['main.js'],
    nodeStdout:
      'lines close: t,p\nlines line: p,t\nread close: t,p\nread data: p,t\nread end: t,p\nwrite callback: p,t\nwrite close: t,p\nwrite drain: p,t\nwrite finish: t,p\n',
  },
  {
    name: 'next-tick-server-events',
    files: { 'main.js': SERVER_EVENTS },
    argv: ['main.js'],
    nodeStdout: 'listening,tick,close,tick,listening,tick,close,tick\n',
  },
  ...beforeExitPrograms.map(({ name, body, node }) => ({
    name: `next-tick-before-exit-${name}`,
    files: { 'main.js': body },
    argv: ['main.js'],
    nodeStdout: node,
  })),
  {
    name: 'next-tick-throwing-listeners',
    files: { 'main.js': THROWING_LISTENERS },
    argv: ['main.js'],
    nodeStdout: 'connection U t p\nrequest U t p\nbeforeExit U t p\n',
  },
  { name: 'loop-entries', files: { 'loop-entries.cjs': LOOP_ENTRIES }, argv: ['loop-entries.cjs'] },
];

/** `node -r <preload> <program>`: a CommonJS main runs ahead of the preload's ticks, an ES module behind them. */
const PRELOADS = `const { spawn } = require('node:child_process');
const text = require('node:fs').readFileSync('main.mjs', 'utf8');
const run = (name, ...args) => new Promise((done) => {
  const child = spawn(process.execPath, args);
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk; });
  child.on('close', (code) => done([name, code, ...out.trim().split('\\n')].join(' ')));
});
Promise.all([
  run('hooks-cjs', '-r', './hooks.js', 'main.js'),
  run('ticks-cjs', '-r', './ticks.js', 'main.js'),
  run('ticks-esm', '-r', './ticks.js', 'main.mjs'),
  run('ticks-eval-esm', '-r', './ticks.js', '--input-type=module', '-e', text),
]).then((lines) => console.log(lines.join('\\n')));
`;
const queues = (name: string): string =>
  `Promise.resolve().then(() => console.log('${name}p')); process.nextTick(() => console.log('${name}t'));\n`;

/** Each row in its own `worker_threads` Worker / child process: the COI host only (no-COI has neither). */
export const nextTickCoiNodeFilePrograms: readonly NodeFileProgram[] = [
  {
    name: 'loop-entries-processes',
    files: { 'loop-entries.cjs': LOOP_ENTRIES },
    argv: ['loop-entries.cjs', 'processes'],
  },
  {
    name: 'next-tick-preloads',
    files: {
      'start.js': PRELOADS,
      'hooks.js':
        "require('node:module').registerHooks({ load: (url, at, next) => next(url, at) });\n",
      'ticks.js': queues('r'),
      'main.js': `${queues('')}console.log('main');\n`,
      'main.mjs': `${queues('')}console.log('main');\n`,
    },
    argv: ['start.js'],
    nodeStdout:
      'hooks-cjs 0 main t p\nticks-cjs 0 main rt t rp p\nticks-esm 0 rt rp main p t\nticks-eval-esm 0 rt rp main p t\n',
  },
  ...(['worker', 'child'] as const).map((kind) => ({
    name: `next-tick-in-${kind}`,
    files: {
      'main.js': RUN_IN(kind),
      ...Object.fromEntries(
        ['top-tick-first', 'in-promise-job', 'after-await', 'timer'].map((n) => [
          `${n}.js`,
          source(n),
        ]),
      ),
    },
    argv: ['main.js'],
    nodeStdout:
      'top-tick-first=t,p in-promise-job=p1,p2,p3,t after-await=a1,a2,a3,t timer=A,tA,pA,B,tB,pB\n',
  })),
];
