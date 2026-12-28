// Bytes at a port between processes: how each end hears that the other exited, was killed or reset.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(import.meta.url);
const HOST = '127.0.0.1';
const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
const spin = (ms) => {
  for (const until = Date.now() + ms; Date.now() < until; );
};
const [role, given, port] = process.argv.slice(2);

const servers = {
  echo: (s) => s.on('data', (d) => s.write(d)),
  deaf: (s) => s.pause(),
  exit: (s) =>
    s.once('data', () => {
      s.write('last');
      s.write(' words', () => process.exit());
    }),
  reset: (s) => s.once('data', () => s.resetAndDestroy()),
  close: (s) => s.on('error', () => {}).destroy(),
  drop: (s) => {
    spin(400);
    s.destroy();
  },
  busy: (s) => {
    s.write('hello');
    spin(1500);
  },
};
const clients = {
  flood: (s) => {
    const more = () => {
      while (s.write(Buffer.alloc(65_536)));
    };
    s.on('drain', more);
    more();
  },
  leave: (s) => s.write('x', () => process.exit()),
  crash: (s) => {
    s.write('x');
    throw new Error('mine');
  },
  'end, exit': (s) => {
    s.end('bytes');
    process.exit();
  },
  'end, tick, exit': (s) => {
    s.end('bytes');
    process.nextTick(() => process.exit());
  },
  'end, crash': (s) => {
    s.end();
    throw new Error('mine');
  },
  note: (s) => {
    s.write('x');
    s.write(Buffer.alloc(100_000));
    process.exit();
  },
  last: (s) => s.unref().end(Buffer.alloc(8_000_000)),
  reset: (s) => s.once('data', () => s.resetAndDestroy()),
  close: (s) => s.on('error', () => {}).destroy(),
};

if (role === 'server') {
  let connections = 0;
  let open = 0;
  const server = net.createServer((s) => {
    connections++;
    open++;
    s.on('close', () => open--);
    servers[given](s.on('error', () => {}));
  });
  process.on('message', (ms) => {
    if (!ms) return process.send([connections, open]);
    process.send('busy', () => spin(ms));
  });
  server.listen(Number(port), HOST, () => process.send(server.address().port));
} else if (role === 'let go') {
  // Gone at once, and heard.
  net.connect(Number(port), HOST).unref().write('note');
} else if (role === 'idle') {
  // What a lookup waits for holds the process, not its socket.
  net.connect({ port: Number(port), host: 'localhost', lookup() {} });
  // An idle time of no connection holds no process.
  for (const s of [new net.Socket(), net.connect(Number(port), HOST), net.connect(Number(port))])
    s.setTimeout(20_000, () => {})
      .destroy()
      .setTimeout(20_000);
  setTimeout(() => process.exit(9), 5000).unref();
} else if (role === 'client') {
  const socket = net.connect(Number(port), HOST, () => clients[given](socket));
} else {
  // Ports of their own: without the table two processes' `listen(0)` may give one number.
  let next = 4100;
  const serve = async (how) => {
    const child = fork(file, ['server', how, ++next]);
    child.port = (await once(child, 'message'))[0];
    return child;
  };
  const heard = (socket) => {
    const list = [];
    let bytes = 0;
    let text = '';
    for (const event of ['end', 'error', 'close'])
      socket.on(event, (e) =>
        list.push([event, ...(event === 'close' ? [e] : e ? [e.syscall, e.code] : [])].join(' ')),
      );
    socket.on('data', (d) => {
      bytes += d.length;
      if (bytes < 100) text += d;
    });
    socket.over = new Promise((ok) => socket.on('close', ok));
    socket.told = () => `${list.join(', ')} | ${text}`;
    socket.bytes = () => bytes;
    return socket;
  };
  const connect = async (child) => {
    const socket = heard(net.connect(child.port, HOST));
    await once(socket, 'connect');
    return socket;
  };
  const [echo, deaf, exit, reset, close, drop, busy] = await Promise.all(
    ['echo', 'deaf', 'exit', 'reset', 'close', 'drop', 'busy'].map(serve),
  );

  let s = await connect(echo);
  s.write('hey');
  await once(s, 'data');
  echo.kill('SIGKILL');
  await s.over;
  console.log('server killed:', s.told());

  s = await connect(deaf);
  const cut = new Promise((ok) =>
    s.write(Buffer.alloc(3e7), (e) => ok(`${e?.syscall} ${e?.code}`)),
  );
  await soon(300);
  deaf.kill('SIGKILL');
  await s.over;
  console.log('killed over unread bytes:', s.told(), await cut);

  // This side is busy until the server has closed: it hears of that after it wrote.
  for (const [name, waits, times] of [
    ['before', 0, 1],
    ['after', 800, 1],
    ['twice after', 800, 2],
  ]) {
    s = await connect(drop);
    spin(waits);
    for (let i = 0; i < times; i++) s.write(Buffer.alloc(200_000));
    spin(800 - waits);
    await s.over;
    console.log('written', name, 'the server closed:', s.told());
  }

  // A server may know its clients by it.
  const many = Array.from({ length: 300 }, () => net.connect(reset.port, HOST));
  await Promise.all(many.map((c) => once(c, 'connect')));
  console.log('ports of 300 clients:', new Set(many.map((c) => c.localPort)).size);
  for (const c of many) c.destroy();

  const asked = Date.now();
  s = await connect(busy);
  await once(s, 'data');
  console.log('a greeting before a computation:', s.told(), Date.now() - asked < 1000);
  s.destroy();

  s = await connect(exit);
  s.write('x');
  await s.over;
  console.log('server exits:', s.told());

  const idle = fork(file, ['idle', '', reset.port]);
  console.log('idle:', await once(idle, 'exit'));

  drop.kill();
  busy.kill();
  s = await connect(reset);
  s.write('x');
  await s.over;
  console.log('server resets:', s.told());
  reset.kill();

  // Both at once.
  for (let i = 0; i < 20; i++) {
    s = await connect(close);
    s.on('error', () => {}).destroy();
    await s.over;
  }
  s = await connect(close);
  await s.over;
  console.log('both close, then one:', s.told());
  close.kill();

  s = heard(net.connect(echo.port, HOST));
  await s.over;
  console.log('nobody:', s.told());

  const server = net.createServer();
  await new Promise((ok) => server.listen(0, HOST, ok));
  const leaving = ['leave', 'crash', 'end, exit', 'end, tick, exit', 'end, crash', 'note'];
  for (const how of ['flood', ...leaving, 'last', 'reset', 'close']) {
    const child = fork(file, ['client', how, server.address().port]);
    const exited = once(child, 'exit');
    const [peer] = await once(server, 'connection');
    heard(peer);
    if (how === 'reset') peer.write('now');
    if (how === 'flood') {
      while (peer.bytes() < 5e6) await soon(5);
      child.kill('SIGKILL');
    }
    await peer.over;
    const [code] = await exited;
    console.log(
      `client, ${how}:`,
      peer.told().split(' | ')[0],
      how === 'flood' || peer.bytes(),
      code,
    );
  }
  for (let i = 0; i < 5; i++) {
    const exited = once(fork(file, ['let go', '', server.address().port]), 'exit');
    const [peer] = await once(server, 'connection');
    await heard(peer).over;
    console.log('client let go:', peer.told(), (await exited)[0]);
  }

  // Clients that lose patience with a server that computes: it hears that they left.
  const slow = await serve('echo');
  slow.send(1200);
  await once(slow, 'message');
  s = heard(net.connect({ port: slow.port, host: HOST, timeout: 200 }));
  s.on('timeout', () => s.destroy());
  const { default: pg } = await import('pg');
  const db = new pg.Client({ host: HOST, port: slow.port, connectionTimeoutMillis: 300 });
  const [refused] = await Promise.all([db.connect().catch((e) => e), s.over]);
  console.log('impatient:', s.told(), refused.message);
  let count;
  do {
    await soon(20);
    slow.send(0);
    [count] = await once(slow, 'message');
  } while (count[0] < 2 || count[1] > 0);
  console.log('it saw them come and go:', ...count);
  slow.kill();

  // The server closes as it lets the client in: what that one wrote and left comes all the same.
  const single = net.createServer((s) => single.close(heard(s)));
  await new Promise((ok) => single.listen(0, HOST, ok));
  const noting = once(fork(file, ['client', 'note', single.address().port]), 'exit');
  const [last] = await once(single, 'connection');
  await last.over;
  console.log(
    'client of a closed server:',
    last.told().split(' | ')[0],
    last.bytes(),
    (await noting)[0],
  );

  // A write that will never go out has a callback that throws: the socket closes all the same.
  s = heard(net.connect(server.address().port, HOST));
  const [[peer]] = await Promise.all([once(server, 'connection'), once(s, 'connect')]);
  const thrown = once(process, 'uncaughtException');
  s.write(Buffer.alloc(8e6), (error) => {
    throw error;
  });
  setImmediate(() => s.destroy());
  const [error] = await thrown;
  await s.over;
  console.log('careless:', error.code, s.told());
  peer.destroy();
  server.close(() => console.log('closed'));
}
