/**
 * The `AsyncLocalStorage` store an uncaught error's listeners read: Node's is the one its callback
 * left by. One program a row; `node-file-programs.ts` runs them on every host. A same-realm child:
 * `child_process-exec-uncaught-store.test.ts`.
 */
import type { NodeFileProgram } from './node-file-programs.ts';

const HEAD = `const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
const at = (name) => console.log(name, als.getStore());
`;
const HEARD = `process.on('uncaughtExceptionMonitor', () => at('monitor'));
process.on('uncaughtException', (e) => { at(e.message); process.nextTick(at, 'tick'); });
`;
/** An iterator that throws inside rifty's own code, which catches it. */
const CAUGHT = `const caught = () => require('stream/consumers').text({
  [Symbol.asyncIterator]() { return this; },
  next() { als.enterWith('caught'); throw new Error('y'); },
}).catch(() => {});
`;
const row = (name: string, code: string): NodeFileProgram => ({
  name: `uncaught-store-${name}`,
  files: { 'main.js': HEAD + code },
  argv: ['main.js'],
});
/** One throw a program: the order of two callbacks is not the row's. */
const thrown = (name: string, code: string): NodeFileProgram =>
  row(name, `${HEARD}als.run('${name}', () => { ${code} });\n`);

export const uncaughtContextPrograms: readonly NodeFileProgram[] = [
  thrown('timer', "setTimeout(() => { throw new Error('x'); }, 1);"),
  thrown('immediate', "setImmediate(() => { throw new Error('x'); });"),
  thrown('tick', "process.nextTick(() => { throw new Error('x'); });"),
  thrown('microtask', "queueMicrotask(() => { throw new Error('x'); });"),
  thrown('fs', "require('fs').readFile(__filename, () => { throw new Error('x'); });"),
  thrown(
    'stream',
    "require('fs').createReadStream(__filename).on('data', () => { throw new Error('x'); });",
  ),
  thrown('nested', "setTimeout(() => als.run('inner', () => { throw new Error('x'); }), 1);"),
  thrown('entered', "setTimeout(() => { als.enterWith('later'); throw new Error('x'); }, 1);"),
  row('entry', `${HEARD}als.run('entry', () => { throw new Error('x'); });\n`),
  row(
    'http-response',
    `${HEARD}als.run('http', () => {
  const http = require('http');
  const server = http.createServer((req, res) => res.end('ok')).listen(0, () => {
    http.get({ port: server.address().port }, (res) => {
      res.resume();
      server.close();
      throw new Error('x');
    });
  });
});
`,
  ),
  row(
    'http-request-handler',
    `${HEARD}als.run('http', () => {
  const http = require('http');
  const server = http.createServer((req, res) => {
    res.end('ok');
    server.close();
    als.enterWith('request');
    throw new Error('x');
  }).listen(0, () => http.get({ port: server.address().port }, (res) => res.resume()));
});
`,
  ),
  // Every call that runs a function in another store, its throw caught by the program, by Node's or
  // rifty's own code, or left by a `finally` that throws: the next throw is its own callback's.
  row(
    'none-of-a-caught-call',
    `const { AsyncResource } = require('async_hooks');
const { EventEmitter, EventEmitterAsyncResource } = require('events');
const { Readable, Transform, pipeline } = require('stream');
const seen = [];
process.on('uncaughtException', (e) => seen.push(e.message + ': ' + als.getStore()));
process.on('exit', () => console.log(seen.sort().join('\\n')));
const bad = () => { throw new Error('caught'); };
const inB = (make) => als.run('B', make);
const resource = inB(() => new AsyncResource('R'));
const emitter = inB(() => new EventEmitterAsyncResource({ name: 'E' })).on('x', bad);
const plain = new EventEmitter().on('x', bad);
const calls = {
  'AsyncResource.bind': inB(() => AsyncResource.bind(bad)),
  'resource.bind': resource.bind(bad),
  runInAsyncScope: () => resource.runInAsyncScope(bad),
  'AsyncLocalStorage.bind': inB(() => AsyncLocalStorage.bind(bad)),
  snapshot: ((run) => () => run(bad))(inB(() => AsyncLocalStorage.snapshot())),
  run: () => als.run('B', bad),
  'run, entered': () => als.run('B', () => { als.enterWith('C'); bad(); }),
  exit: () => als.exit(bad),
  emit: () => emitter.emit('x'),
  'emit in run': () => als.run('B', () => plain.emit('x')),
  'dispatchEvent of a listener that catches': () => {
    const target = new EventTarget();
    target.addEventListener('x', () => { try { als.run('B', bad); } catch {} });
    target.dispatchEvent(new Event('x'));
  },
};
const libraries = {
  'stream read': (done) => new Readable({ read: () => als.run('B', bad) }).on('error', done).resume(),
  'stream transform': (done) => new Transform({ transform: () => als.run('B', bad) }).on('error', done).end('a'),
  pipeline: (done) => pipeline(async function* () { als.run('B', bad); }, async (s) => { for await (const _ of s); }, done),
  consumers: (done) => als.run('B', () => require('stream/consumers').text({ [Symbol.asyncIterator]: () => ({ next: bad }) })).catch(done),
  promise: (done) => new Promise(() => als.run('B', bad)).catch(done),
  'async function': (done) => (async () => als.run('B', bad))().catch(done),
};
const outer = {
  timer: (run) => setTimeout(run, 1),
  immediate: (run) => setImmediate(run),
  tick: (run) => process.nextTick(run),
  microtask: (run) => queueMicrotask(run),
  fs: (run) => require('fs').stat('.', run),
};
for (const [store, inStore] of [['A', (run) => als.run('A', run)], ['no', (run) => run()]])
  for (const [place, later] of Object.entries(outer)) {
    const label = (name) => store + ' store, ' + place + ', ' + name;
    for (const [name, call] of Object.entries(calls)) {
      inStore(() => later(() => {
        try { call(); } catch {}
        throw new Error(label(name));
      }));
      inStore(() => later(() => {
        try { call(); } finally { throw new Error(label(name) + ', finally'); }
      }));
    }
    for (const [name, call] of Object.entries(libraries)) {
      inStore(() => later(() => {
        call(() => {});
        throw new Error(label(name) + ', at once');
      }));
      inStore(() => later(() => call(() => setTimeout(() => { throw new Error(label(name) + ', later'); }, 1))));
    }
  }
`,
  ),
  ...Object.entries({
    entry: (code: string) => code,
    listener: (code: string) =>
      `const { port1, port2 } = new MessageChannel();
port1.addEventListener('message', () => { port1.close(); ${code} });
port1.start();
port2.postMessage(1);`,
  }).map(([name, wrap]) =>
    row(
      `none-after-a-caught-iterator-in-a-${name}`,
      `${HEARD}${CAUGHT}${wrap("als.run('caught', caught); throw new Error('x');")}
`,
    ),
  ),
  // Caught in an earlier job; the engine itself calls the one that throws.
  row(
    'none-after-a-caught-iterator-in-a-finalizer',
    `${HEARD}${CAUGHT}als.run('caught', caught);
const registry = new FinalizationRegistry(() => { clearInterval(t); throw new Error('x'); });
registry.register({}, 0);
const t = setInterval(() => { registry.junk = Array.from({ length: 2e5 }, (_, i) => ({ i })); }, 1);
`,
  ),
  {
    ...row('none-in-a-microtask-older-than-stores', ''),
    files: {
      'main.js': `queueMicrotask(() => { throw new Error('x'); });\n${HEAD}${HEARD}${CAUGHT}als.run('caught', caught);\n`,
    },
  },
  ...Object.entries({
    'zlib-callback': `const z = als.run('made', () => require('zlib').createGzip());
als.run('used', () => z.write('a', () => { throw new Error('x'); }));`,
    'http-listener': `const server = als.run('made', () => require('http').createServer((req, res) => {
  res.end();
  server.close();
  throw new Error('x');
}));
als.run('listen', () => server.listen(0, () =>
  als.run('used', () => require('http').get({ port: server.address().port, agent: false }).on('response', (r) => r.resume()))));`,
    'http-response-entered': `const http = require('http');
const server = http.createServer((req, res) => { res.end(); server.close(); });
als.run('listen', () => server.listen(0, () =>
  als.run('used', () => http.get({ port: server.address().port, agent: false }, (r) => {
    r.resume();
    als.enterWith('new');
    throw new Error('x');
  }))));`,
    'http-response': `const http = require('http');
const server = http.createServer((req, res) => { res.end(); server.close(); });
als.run('listen', () => server.listen(0, () =>
  als.run('used', () => http.get({ port: server.address().port, agent: false }, (r) => { r.resume(); throw new Error('x'); }))));`,
    'http-write': `const http = require('http');
const server = http.createServer((req, res) => als.run('used', () => {
  res.write('a', () => { server.close(); res.end(); als.enterWith('new'); throw new Error('x'); });
}));
server.listen(0, () => http.get({ port: server.address().port, agent: false }, (r) => r.resume()));`,
    'path-socket': `const net = require('net');
const server = net.createServer((c) => c.end('a'));
server.listen('./s.sock', () => als.run('used', () => net.connect('./s.sock').on('data', () => {
  server.close();
  als.enterWith('new');
  throw new Error('x');
})));`,
    'exec-file': `als.run('used', () => require('child_process')
  .execFile(process.execPath, ['-e', '0'], () => { throw new Error('x'); }));`,
    'before-exit': `als.run('used', () => process.once('beforeExit', () => { als.enterWith('new'); throw new Error('x'); }));`,
    'child-stdout': `als.run('used', () => require('child_process')
  .spawn(process.execPath, ['-e', 'console.log(1)'])
  .stdout.on('data', () => { als.enterWith('new'); throw new Error('x'); }));`,
    'worker-message': `als.run('used', () => new (require('worker_threads').Worker)(
  'require("worker_threads").parentPort.postMessage(1)', { eval: true },
).on('message', () => { als.enterWith('new'); throw new Error('x'); }));`,
    'http-timeout': `const http = require('http');
const server = http.createServer((req, res) => setTimeout(() => { res.end(); server.close(); }, 100));
server.listen(0, () => {
  const req = als.run('used', () => http.get({ port: server.address().port, agent: false }, (r) => r.resume()));
  als.run('later', () => req.setTimeout(20, () => { als.enterWith('new'); throw new Error('x'); }));
});`,
  }).map(([name, code]) => row(`of-${name}`, `${HEARD}${code}\n`)),
  // Called in one store, heard in another: the caller's `catch` goes on in its own, now and in its jobs.
  ...Object.entries({
    kill: [
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 500)'])",
      'exit',
      'c.kill()',
    ],
    'process-kill': [
      'process',
      'SIGUSR2',
      "setTimeout(() => {}, 60); process.kill(process.pid, 'SIGUSR2')",
    ],
  }).map(([name, [make, event, call]]) => ({
    ...row(`called-${name}`, ''),
    files: {
      'main.js': `${HEAD}process.on('uncaughtException', (e) => at(e.message));
const c = als.run('A', () => ${make});
als.run('A', () => c.on('${event}', () => { throw new Error('x'); }));
als.run('B', () => {
  try { ${call}; } catch { at('caught'); }
  at('after');
  queueMicrotask(() => at('microtask'));
});
`,
      'c.js': "process.on('disconnect', () => {});\n",
    },
  })),
  // Jobs that carry no store of their own, older than the throw: the report's is not theirs.
  {
    ...row('then-in-an-older-reaction', ''),
    files: {
      'main.js': `let done;
new Promise((resolve) => { done = resolve; }).then(() => at('reaction'));
${HEAD}process.on('uncaughtException', (e) => at(e.message));
als.run('A', () => setTimeout(() => { done(); throw new Error('x'); }, 1));
`,
    },
  },
  row(
    'then-in-a-pull',
    `process.on('uncaughtException', (e) => at(e.message));
let wake;
const reader = als.run('B', () => new ReadableStream({ pull(c) {
  at('pull');
  return new Promise((r) => { wake = () => { c.enqueue('x'); r(); }; });
} })).getReader();
als.run('B', () => { reader.read(); reader.read(); });
als.run('A', () => setTimeout(() => { wake(); throw new Error('x'); }, 20));
`,
  ),
  row(
    'then-after-a-told-one',
    `process.once('uncaughtException', (e) => {
  at(e.message);
  setImmediate(() => { at('immediate'); port2.postMessage(1); });
});
const { port1, port2 } = new MessageChannel();
port1.onmessage = () => { at('message'); port1.close(); };
als.run('a', () => setTimeout(() => {
  queueMicrotask(() => at('microtask'));
  throw new Error('x');
}, 1));
`,
  ),
  thrown(
    'microtask-enters',
    "queueMicrotask(() => { als.enterWith('new'); throw new Error('x'); });",
  ),
  {
    ...thrown('worker', "new (require('worker_threads').Worker)('./w.js');"),
    files: {
      'main.js': `${HEAD}${HEARD}als.run('worker', () => new (require('worker_threads').Worker)('./w.js'));\n`,
      'w.js': "throw new Error('x');\n",
    },
  },
  row(
    'child-exit',
    `${HEARD}als.run('parent', () => require('child_process').spawn(process.execPath, ['-e', '0'])
  .on('exit', () => { throw new Error('x'); }));
`,
  ),
  // Rifty's own task gives them, in another store than its own.
  row(
    'signal',
    `${HEARD}als.run('listener', () => process.on('SIGUSR2', () => { throw new Error('x'); }));
als.run('sender', () => setImmediate(() => process.kill(process.pid, 'SIGUSR2')));
setTimeout(() => {}, 60);
`,
  ),
  row(
    'second-watcher',
    `${HEARD}const fs = require('fs');
fs.mkdirSync('da');
fs.mkdirSync('db');
const first = als.run('first', () => fs.watch('da', () => {}));
const second = als.run('second', () => fs.watch('db', () => {
  first.close();
  second.close();
  throw new Error('x');
}));
setTimeout(() => fs.writeFileSync('db/f', '1'), 60);
`,
  ),
  {
    ...row('message-to-a-worker', ''),
    files: {
      'main.js': "new (require('worker_threads').Worker)('./w.js').postMessage(1);\n",
      'w.js': `${HEAD}${HEARD}als.run('listener', () => require('worker_threads').parentPort.once('message', () => { throw new Error('x'); }));\n`,
    },
  },
  // Thrown before the job that caught the one before it is over.
  // Rifty's own code runs in another request's store and throws: into the program's `try`; or, a
  // listener's throw, into the code that reads the message, with ticks and jobs of the program behind it.
  row(
    'of-a-freed-socket',
    `process.on('uncaughtException', (e) => at(e.message));
const http = require('http');
const agent = new http.Agent();
agent.maxSockets = 0;
const options = { host: 'localhost', port: 8000, agent };
const queued = als.run('B', () => http.request(options)).on('error', () => {});
queued.timeout = -1;
const socket = new (require('stream').Duplex)({ read() {} }).on('error', () => {});
als.run('A', () => setImmediate(() => {
  try { agent.emit('free', socket, options); } catch { at('caught'); }
  queued.destroy();
  socket.destroy();
  throw new Error('x');
}));
`,
  ),
  // A Worker that never ran tells its `'exit'` inside `terminate()` (Node: later, uncaught).
  row(
    'of-a-worker-terminated',
    `process.on('uncaughtException', (e) => at(e.message));
const { Worker } = require('worker_threads');
const worker = als.run('B', () => new Worker(new URL('data:text/javascript,0')));
worker.on('error', () => {}).on('exit', () => { throw new Error('exit'); });
als.run('A', () => process.nextTick(() => {
  try { worker.terminate(); } catch { at('caught'); }
  throw new Error('x');
}));
`,
  ),
  ...['', 'r.destroy(); '].map((destroys) =>
    row(
      `of-http-data${destroys && '-destroyed'}`,
      `const seen = [];
process.on('uncaughtException', (e) => seen.push(e.message + ': ' + als.getStore()));
process.on('exit', () => console.log(seen.sort().join('\\n')));
const signal = new AbortController();
signal.signal.addEventListener('abort', () => { throw new Error('job'); });
let done;
new Promise((resolve) => { done = resolve; }).then(() => signal.abort());
const http = require('http');
const server = http.createServer((req, res) => { res.write('1'); setTimeout(() => res.end('2'), 50); });
server.listen(0, () => als.run('R', () => {
  let chunks = 0;
  http.get({ port: server.address().port, agent: false }, (r) => r.on('error', () => {}).on('data', () => {
    if (++chunks < 2) return;
    server.close();
    als.run('T', () => process.nextTick(() => { throw new Error('tick'); }));
    done();
    ${destroys}throw new Error('data');
  }));
}));
`,
    ),
  ),
  row(
    'none-in-a-job-after-a-caught-one',
    `process.on('uncaughtException', (e) => at(e.message));
let reads = 0;
const source = { [Symbol.asyncIterator]() { return { next() {
  if (reads++) throw new Error('y');
  return Promise.resolve({ value: 'a', done: false });
} }; } };
als.run('caught', () => require('stream/consumers').text(source)).catch(() => {});
for (let jobs = 0; jobs < 12; jobs++) {
  const signal = new AbortController();
  signal.signal.addEventListener('abort', () => { throw new Error('x'); });
  (async () => { for (let i = 0; i < jobs; i++) await null; signal.abort(); })();
}
`,
  ),
  ...['undefined', '5'].map((value) =>
    row(
      `value-${value}`,
      `${HEARD.replace('e.message', 'e')}als.run('value', () => setTimeout(() => { throw ${value}; }, 1));\n`,
    ),
  ),
  row(
    'with-a-domain',
    `${HEARD}require('domain').create().run(() => {});
als.run('timer', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  // One context for all that follows the throw: what a listener enters is there to the end.
  row(
    'listener-throws',
    `process.on('uncaughtException', () => {
  const e = new Error('second');
  Object.defineProperty(e, 'stack', { get() { at('stack'); return 'S'; } });
  als.enterWith('listener');
  throw e;
});
process.on('exit', () => at('exit'));
als.run('first', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  row(
    'monitor-enters',
    `process.on('uncaughtExceptionMonitor', () => { at('monitor'); als.enterWith('entered'); });
process.on('exit', () => at('exit'));
als.run('fatal', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  row(
    'listener-enters',
    `process.on('uncaughtException', () => {
  at('heard');
  als.enterWith('entered');
  process.nextTick(at, 'tick');
  queueMicrotask(() => at('microtask'));
});
process.on('uncaughtException', () => at('second'));
process.on('exit', () => at('exit'));
als.run('first', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  row(
    'read-by-the-report',
    `const e = new Error('x');
Object.defineProperty(e, 'stack', { get() { at('stack'); return 'S'; } });
als.run('fatal', () => setTimeout(() => { throw e; }, 1));
`,
  ),
  {
    ...row(
      'read-by-the-report-of-an-eval',
      `Error.prepareStackTrace = () => 'S ' + als.getStore();
const e = new Error('x');
als.run('fatal', () => setTimeout(() => { throw e; }, 1));
`,
    ),
    argv: ['-e', "require('./main.js')"],
    line: `-e "require('./main.js')"`,
  },
  // Many in one program: each its own.
  row(
    'many',
    `const seen = [];
process.on('uncaughtException', (e) => seen.push(e.message + ': ' + als.getStore()));
process.on('exit', () => console.log(seen.sort().join('\\n')));
const T = (name, fn) => als.run(name, fn);
const fail = (name) => { throw new Error(name); };
T('timer', () => setTimeout(() => fail('timer'), 1));
T('immediate', () => setImmediate(() => fail('immediate')));
T('tick', () => process.nextTick(() => fail('tick')));
T('micro', () => queueMicrotask(() => fail('micro')));
T('interval', () => { const i = setInterval(() => { clearInterval(i); fail('interval'); }, 3); });
T('fs', () => require('fs').stat('.', () => fail('fs')));
T('outer', () => setTimeout(() => T('inner', () => fail('left')), 1));
setTimeout(() => fail('none'), 1);
T('caught', () => setTimeout(() => { try { T('x', () => fail('x')); } catch {} fail('after caught'); }, 2));
`,
  ),
  row(
    'capture-callback',
    `process.setUncaughtExceptionCaptureCallback((e) => at(e.message));
als.run('captured', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  row(
    'exit-of-a-fatal',
    `process.on('exit', () => at('exit'));
als.run('fatal', () => setTimeout(() => { throw new Error('x'); }, 1));
`,
  ),
  // Of a rejection, Node: the store its promise was rejected in.
  thrown('rejection', "Promise.reject(new Error('x'));"),
  // The answer begins before the socket's timeout is heard: its listener's throw is of its own store.
  row(
    'of-http-timeout-written',
    `process.on('uncaughtException', (e) => at(e.message));
const s = require('http').createServer((req, res) => {
  als.run('A', () => req.socket.setTimeout(50, () => { at('listener'); res.end(); s.close(); throw new Error('timeout'); }));
  als.run('B', () => setImmediate(() => res.write('hi')));
});
s.listen(0, () => require('http').get({ port: s.address().port, agent: false }, (r) => r.resume()));
`,
  ),
  {
    ...row('of-stdin', ''),
    files: {
      'main.js':
        "const c = require('child_process').spawn(process.execPath, ['child.js']);\nc.stdout.pipe(process.stdout);\nc.stdin.end('a');\n",
      // Read in no store, whoever asks for what waits.
      'child.js': `${HEAD}${HEARD}process.stdin.on('data', () => { throw new Error('x'); }).pause();
als.run('resumed', () => setTimeout(() => process.stdin.resume(), 20));
`,
    },
  },
  row(
    'of-a-port',
    `${HEARD}const { MessageChannel } = require('worker_threads');
als.run('made', () => {
  const { port1, port2 } = new MessageChannel();
  als.run('listens', () => {
    port1.on('message', () => { at('message'); port2.close(); throw new Error('of a message'); });
    port1.on('close', () => { at('close'); throw new Error('of a close'); });
  });
  als.run('posts', () => port2.postMessage(1));
});
`,
  ),
];
