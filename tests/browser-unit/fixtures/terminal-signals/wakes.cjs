// A parent with no signal listener, dead of Ctrl-C while its children still stop. Whatever can wake a
// program is armed in it: woken, it tries every way out, and none may show, or harm a child.
// `alive`: the same parent with a listener, where every source does wake it.
const { exec, execSync, fork, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const readline = require('node:readline');
const { Worker } = require('node:worker_threads');
const HTTP = 4611;
const CHILD = 4612;
const LATE = 4613;
const role = process.argv[2];
if (role === 'leaf') {
  console.log('leaf');
  if (process.argv[3]) fs.writeFileSync(process.argv[3], 'leaf');
} else if (role === 'logged') {
  // Its stdout is a file of the `sh` between, dead as the parent.
  process.on('SIGINT', () => {});
  process.once('SIGINT', () => {
    console.log('logged stops');
    setTimeout(() => {
      console.log('logged stopped');
      process.exit(0);
    }, 900);
  });
  setInterval(() => {}, 1000);
  fs.writeFileSync('logged.up', '');
} else if (role === 'child') {
  // Its parent is gone, or is about to be: Node says so of a message it could not send.
  process.on('error', () => {});
  process.on('SIGINT', () => {});
  process.once('SIGINT', () => {
    fs.writeFileSync('dead.txt', '');
    http.get({ port: HTTP }).on('error', () => {});
    if (process.connected) process.send('stops');
    console.log('child stops');
    setTimeout(() => {
      for (const port of [HTTP, LATE])
        http.get({ port }, () => leaked(`port ${port}`)).on('error', () => {});
      // All of it goes through the realm its dead parent leaves behind.
      console.log(`child runs ${execSync('node wakes.cjs leaf')}`.trim());
      spawnSync(process.execPath, [__filename, 'leaf'], { stdio: 'inherit' });
      spawn(process.execPath, [__filename, 'leaf']).stdout.on('data', (chunk) => {
        fs.writeFileSync('child.txt', `spawned ${chunk}`);
        console.log('child stopped');
        process.exit(0);
      });
    }, 1500);
  });
  const leaked = (what) => fs.writeFileSync('leak.txt', what);
  process.on('message', () => leaked('message'));
  new BroadcastChannel('leak').onmessage = () => leaked('broadcast');
  http
    .createServer(({ url }, res) => {
      if (url === '/leak') leaked('request');
      res.end('ok');
    })
    .listen(CHILD, () => process.send('up'));
} else if (role === 'over') {
  // The dead parent as somebody's child: what it says, how it ended, a pipe its own child writes on,
  // the input it leaves.
  process.on('SIGINT', () => {});
  const parent = fork(__filename, ['parent'], { stdio: ['inherit', 'pipe', 'inherit', 'ipc'] });
  parent.stdout.pipe(process.stdout);
  parent
    .on('message', (text) => console.log(`over is told ${text}`))
    .on('exit', (code, signal) => {
      console.log(`over sees ${code} ${signal}`);
      process.stdin.once('data', (line) => {
        console.log(`over reads ${line}`.trim());
        process.stdin.pause();
      });
    });
} else {
  // A call that is refused says so too: the other ways out are still to be tried.
  const dead = () => {
    try {
      return fs.existsSync('dead.txt');
    } catch {
      return true;
    }
  };
  const alive = role === 'alive';
  if (alive) process.on('SIGINT', () => {});
  for (const name of ['dead.txt', 'logged.up', 'leak.txt', 'logged.txt', 'child.txt', 'held.txt'])
    fs.rmSync(name, { force: true });
  const held = fs.openSync('held.txt', 'w');
  const stream = fs.createWriteStream('held.txt', { fd: held });
  // The test's own server, beyond this machine for a program in the browser.
  const outside = fs.readFileSync('outside.txt', 'utf8');
  new WebSocket(outside);
  const channel = new BroadcastChannel('leak');
  // One for each bridge a program's code has to the world outside it.
  const ways = [
    // The filesystem.
    () => fs.appendFileSync('leak.txt', 'sync'),
    () => fs.appendFile('leak.txt', 'callback', () => {}),
    () => fs.promises.appendFile('leak.txt', 'promise'),
    () => fs.writeSync(held, 'fd'),
    () => stream.write('stream'),
    () => new (require('node:sqlite').DatabaseSync)('leak.txt').exec('CREATE TABLE t(v)'),
    // Its output and its terminal.
    () => console.log('parent logged'),
    () => console.error('parent logged an error'),
    () => process.stderr.write('parent wrote an error\n'),
    () => fs.writeSync(1, 'parent wrote\n'),
    () => process.stdin.setRawMode(true),
    // Other processes and threads.
    () => spawn(process.execPath, [__filename, 'leaf'], { stdio: 'inherit' }),
    () => spawnSync(process.execPath, [__filename, 'leaf'], { stdio: 'inherit' }),
    () => execSync('node wakes.cjs leaf leak.txt'),
    () => exec('node wakes.cjs leaf leak.txt'),
    () => fork(__filename, ['leaf', 'leak.txt']),
    () => new Worker(__filename, { argv: ['leaf', 'leak.txt'] }),
    () => child.send('leak'),
    () => process.send?.('leak'),
    () => process.on('SIGINT', () => console.log('parent listens')),
    () => process.kill(child.pid, 'SIGKILL'),
    () => child.kill('SIGKILL'),
    // The network.
    () => http.createServer((_, res) => res.end()).listen(LATE),
    () => http.get({ port: CHILD, path: '/leak' }),
    () => fetch(`http://localhost:${CHILD}/leak`),
    () => fetch('https://leak.test/'),
    () => new WebSocket(outside),
    () => new BroadcastChannel('leak').postMessage('leak'),
    () => channel.postMessage('leak'),
    // Its own end.
    () => process.exit(7),
    () => process.reallyExit(7),
    () => process.kill(process.pid, 'SIGKILL'),
    () => process.abort(),
  ];
  const arm = (name, start) => {
    let told = false;
    start(() => {
      if (!dead() || told) return !told;
      told = true;
      if (alive) return console.log(`parent woke: ${name}`);
      for (const way of ways) {
        try {
          way();
        } catch {}
      }
      throw new Error(`parent throws: ${name}`);
    });
  };
  const again = (name, step) =>
    arm(name, (woke) => {
      const next = () => woke() && step(next);
      step(next);
    });
  const promised = (name, step) =>
    arm(name, async (woke) => {
      do await step().catch(() => {});
      while (woke());
    });
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const child = fork(__filename, ['child'], {
    stdio: ['ignore', process.stdout, 'inherit', 'ipc'],
  });
  spawn('sh', ['-c', 'node wakes.cjs logged > logged.txt'], { stdio: 'inherit' });
  child.once('message', () => {
    arm('child message', (woke) => child.on('message', woke));
    arm('child exit', (woke) => child.on('exit', woke));
    again('timeout', (next) => setTimeout(next, 5));
    again('immediate', (next) => setImmediate(next));
    arm('watch', (woke) => fs.watch('.', woke));
    arm('watchFile', (woke) => fs.watchFile('dead.txt', { interval: 20 }, woke));
    arm('http server', (woke) =>
      http
        .createServer((_, res) => {
          woke();
          res.end();
        })
        .listen(HTTP),
    );
    again('http client', (next) =>
      http
        .get({ port: CHILD }, (res) => res.resume().on('end', next))
        .on('error', () => setTimeout(next, 5)),
    );
    arm('stdin', (woke) => readline.createInterface({ input: process.stdin }).on('line', woke));
    arm('message port', (woke) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => woke() && port1.postMessage(0);
      port2.onmessage = () => woke() && port2.postMessage(0);
      port1.postMessage(0);
    });
    arm('broadcast', (woke) => {
      const [a, b] = [new BroadcastChannel('w'), new BroadcastChannel('w')];
      a.onmessage = () => woke() && a.postMessage(0);
      b.onmessage = () => woke() && b.postMessage(0);
      a.postMessage(0);
    });
    promised('timers promise', () => require('node:timers/promises').setTimeout(5));
    promised('compile', () => WebAssembly.compile(wasm));
    promised('instantiate', () => WebAssembly.instantiate(wasm));
    promised('compression', () =>
      new Response(new Blob(['a']).stream().pipeThrough(new CompressionStream('gzip'))).text(),
    );
    promised('fetch', () => fetch(`http://localhost:${CHILD}`).then((res) => res.text()));
    process.on('exit', () => console.log('parent exit'));
    process.on('beforeExit', () => console.log('parent has nothing to do'));
    if (alive) child.on('exit', () => setTimeout(() => process.exit(0), 300));
    const up = setInterval(() => {
      if (!fs.existsSync('logged.up')) return;
      clearInterval(up);
      setTimeout(() => console.log('parent RD'), 300);
    }, 20);
  });
}
