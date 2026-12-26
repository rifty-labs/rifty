// Every way the event loop enters guest code: a promise job, then a tick, queued in the callback.
// Node runs the tick first (its callback scope closes before the microtasks) in each of them.
// Not here: what Node itself emits in a promise job (a `FileHandle`'s stream, row `next-tick-file-handle-streams`).
// A new event rifty emits after an `await` of its own is noticed only if a step here causes it (ADR-0664).
const path = require('node:path');
const wanted = process.argv.slice(2);
const { workerData } = require('node:worker_threads');
const processes = wanted.includes('processes');
const seen = {};
const pair = (name) => {
  if (seen[name] !== undefined) return;
  seen[name] = [];
  Promise.resolve().then(() => seen[name].push('p'));
  process.nextTick(() => seen[name].push('t'));
};

// rifty only: a listener of this program entered from a rifty frame with no turn open.
const bypassed = new Set();
const turns = globalThis[Symbol.for('rifty.io.turns.v1')];
if (turns !== undefined) {
  Error.stackTraceLimit = Number.POSITIVE_INFINITY;
  const frames = () => {
    const lines = new Error().stack.split('\n').slice(1);
    const resumed = lines.findIndex((line) => line.includes('at async '));
    return (resumed < 0 ? lines : lines.slice(0, resumed)).map((line) => line.includes(__dirname));
  };
  const proto = require('node:events').prototype;
  const ours = new WeakSet();
  for (const name of ['on', 'once', 'addListener', 'prependListener']) {
    const add = proto[name];
    proto[name] = function (event, listener) {
      const [, , caller, outer] = frames(); // a stream's own `on` calls this one
      if ((caller || outer) && typeof listener === 'function') ours.add(listener);
      return Reflect.apply(add, this, [event, listener]);
    };
  }
  const { emit } = proto;
  proto.emit = function (event, ...args) {
    if (turns.depth === 0 && !frames().at(-1) && this.listeners(event).some((f) => ours.has(f)))
      bypassed.add(`${this.constructor.name}.${String(event)}`);
    return Reflect.apply(emit, this, [event, ...args]);
  };
}

const fs = require('node:fs');
const http = require('node:http');
const file = path.join(__dirname, 'entries.txt');
fs.writeFileSync(file, 'one\ntwo\n');
let steps = {
  timer: (done) => setTimeout(done, 1),
  interval: (done) => {
    const id = setInterval(() => {
      clearInterval(id);
      done();
    }, 1);
  },
  immediate: (done) => setImmediate(done),
  'fs.readFile': (done) => fs.readFile(file, done),
  'fs.exists': (done) => fs.exists(file, done),
  'fs.readdir': (done) => fs.readdir(__dirname, done),
  'fs.open': (done) =>
    fs.open(file, (_, fd) => {
      pair('fs.open');
      fs.read(fd, Buffer.alloc(4), 0, 4, 0, () => {
        pair('fs.read');
        fs.close(fd, done);
      });
    }),
  // By descriptor alone: the file has no path any more.
  'fd calls': (done) => {
    fs.writeFileSync('gone.txt', 'abcdef');
    const fd = fs.openSync('gone.txt', 'r+');
    fs.unlinkSync('gone.txt');
    const calls = [
      ['fstat', fd],
      ['fsync', fd],
      ['fdatasync', fd],
      ['ftruncate', fd, 3],
      ['futimes', fd, 1, 2],
      ['fchmod', fd, 0o600],
      ['write', fd, 'x', 0],
      ['writev', fd, [Buffer.from('y')], 0],
      ['readv', fd, [Buffer.alloc(2)], 0],
      ['read', fd, Buffer.alloc(2), 0, 2, 0],
      ['close', fd],
    ];
    const step = () => {
      const call = calls.shift();
      if (call === undefined) return done();
      const [name, ...args] = call;
      fs[name](...args, (error) => {
        pair(`fd ${name} ${error?.code}`);
        setTimeout(step, 1);
      });
    };
    step();
  },
  'read stream': (done) => {
    const stream = fs.createReadStream(file);
    for (const event of ['open', 'data', 'end']) stream.on(event, () => pair(`read ${event}`));
    stream.on('close', done);
  },
  'write stream': (done) => {
    const stream = fs.createWriteStream(path.join(__dirname, 'written.txt'));
    stream.write('x', () => pair('write callback'));
    stream.on('finish', () => pair('write finish')).on('close', done);
    stream.end();
  },
  readline: (done) => {
    const lines = require('node:readline').createInterface({ input: fs.createReadStream(file) });
    lines.on('line', () => pair('readline line')).on('close', done);
  },
  randomBytes: (done) => require('node:crypto').randomBytes(8, done),
  pbkdf2: (done) => require('node:crypto').pbkdf2('a', 'b', 1, 8, 'sha256', done),
  gzip: (done) => require('node:zlib').gzip('x', done),
  'gzip stream': (done) => {
    const stream = require('node:zlib').createGzip();
    stream.on('data', () => pair('gzip data')).on('end', done);
    stream.end('x');
  },
  'lookup name': (done) => require('node:dns').lookup('localhost', done),
  'lookup address': (done) => require('node:dns').lookup('127.0.0.1', done),
  callbackify: (done) => require('node:util').callbackify(async () => 1)(done),
  http: (done) => {
    const server = http.createServer((request, response) => {
      pair('http request');
      request.on('data', () => pair('http request data'));
      request.on('end', () => {
        pair('http request end');
        response.end('x', () => pair('http response sent'));
      });
    });
    server.listen(0, () => {
      pair('http listening');
      const { port } = server.address();
      const request = http.request({ port, method: 'POST' }, (response) => {
        pair('http response');
        response
          .on('data', () => pair('http data'))
          .on('end', () => {
            pair('http end');
            server.close(done);
            server.closeAllConnections?.();
          });
      });
      request.on('finish', () => pair('http request sent'));
      request.end('body');
    });
  },
  // A named port takes another way in than port 0. One just freed: any constant may be taken.
  'http fixed port': (done) => {
    const [free, first, second] = [0, 1, 2].map(() => http.createServer());
    free.listen(0, () => {
      const { port } = free.address();
      free.close(() => {
        first.listen(port, () => {
          pair('http fixed listening');
          second.listen(port);
        });
      });
    });
    second.on('error', () => {
      pair('http listen error');
      first.close(done);
    });
  },
  'http drain': (done) => {
    const server = http.createServer((_request, response) => {
      response.once('drain', () => {
        pair('http drain');
        response.end();
      });
      response.write(Buffer.alloc(4e6), () => pair('http written'));
    });
    server.listen(0, () => {
      http.get({ port: server.address().port, agent: false }, (response) => {
        setTimeout(() => response.resume(), 20);
        response.on('end', () => server.close(done));
      });
    });
  },
  'http drop': (done) => {
    const server = http.createServer((_request, response) => {
      http.get({ port: server.address().port, agent: false }).on('error', () => {
        response.end();
        server.close(done);
      });
    });
    server.maxConnections = 1;
    server.on('drop', () => pair('http drop'));
    server.listen(0, () => {
      http.get({ port: server.address().port, agent: false }, (response) => response.resume());
    });
  },
  'http refused': (done) => {
    const server = http.createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => http.get({ port }).on('error', done));
    });
  },
  net: (done) => {
    const server = require('node:net').createServer();
    server.listen(0, () => {
      pair('net listening');
      server.close(done);
    });
  },
  'net connection': (done) => {
    const server = require('node:net').createServer((socket) => {
      pair('net connection');
      socket.on('data', () => {
        pair('net data');
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      });
    });
    server.listen(0, () => {
      http.get({ port: server.address().port }, (response) => {
        response.resume();
        server.close(done);
      });
    });
  },
  'abort timeout': (done) => AbortSignal.timeout(1).addEventListener('abort', done),
  'onabort timeout': (done) => {
    AbortSignal.timeout(1).onabort = done;
  },
  'port onmessage': (done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      done();
      port1.close();
    };
    port2.postMessage(1);
  },
  'port listener': (done) => {
    const { port1, port2 } = new MessageChannel();
    port1.addEventListener('message', () => {
      done();
      port1.close();
    });
    port1.start();
    port2.postMessage(1);
  },
  broadcast: (done) => {
    const [from, to] = [new BroadcastChannel('entries'), new BroadcastChannel('entries')];
    to.onmessage = () => {
      done();
      from.close();
      to.close();
    };
    from.postMessage(1);
  },
  signal: (done) => {
    process.once('SIGUSR2', done);
    process.kill(process.pid, 'SIGUSR2');
  },
};
if (processes) {
  const children = require('node:child_process');
  const { Worker } = require('node:worker_threads');
  steps = {
    spawn: (done) => {
      const child = children.spawn(process.execPath, ['-e', 'console.log(1); console.error(2)']);
      for (const event of ['spawn', 'exit']) child.on(event, () => pair(`child ${event}`));
      child.stdout.on('data', () => pair('child stdout'));
      child.stderr.on('data', () => pair('child stderr'));
      child.on('close', done);
    },
    exec: (done) => children.exec('echo 1', done),
    'spawn error': (done) => children.spawn('no-such-command').on('error', done),
    fork: (done) => {
      const child = children.fork(__filename, ['in-child']);
      child.on('message', (order) => {
        seen['message in a child'] = [order];
        pair('fork message');
        child.disconnect();
      });
      child.on('disconnect', () => pair('fork disconnect')).on('exit', done);
      child.send('go');
    },
    worker: (done) => {
      const worker = new Worker(__filename, { workerData: 'in-thread' });
      worker.on('online', () => pair('worker online'));
      worker.on('message', (order) => {
        seen['message in a thread'] = [order];
        pair('worker message');
      });
      worker.on('exit', done);
      worker.postMessage('go');
    },
  };
}
const reply = (inbox, send) =>
  inbox.once('message', () => {
    pair('here');
    setTimeout(() => send(seen.here.join()), 5);
  });

if (wanted.includes('in-child')) reply(process, (order) => process.send(order));
else if (workerData === 'in-thread') {
  const { parentPort } = require('node:worker_threads');
  reply(parentPort, (order) => parentPort.postMessage(order));
} else {
  (async () => {
    for (const [name, step] of Object.entries(steps)) {
      await new Promise((next) => {
        const late = setTimeout(() => {
          seen[name] ??= ['never'];
          next();
        }, 10_000);
        step(() => {
          pair(name);
          clearTimeout(late);
          setTimeout(next, 5);
        });
      });
    }
    for (const name of Object.keys(seen).sort()) console.log(`${name}: ${seen[name].join()}`);
    console.log(`entered outside a turn: ${[...bypassed].join()}`);
    process.exit(0);
  })();
}
