// A path socket between processes: bytes both ways, its file, and who may bind it.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pieces of 16 KiB. */
const FLOOD = 256;
const stopped = ['corked', 'half-open', 'full', 'paused'];
const [role, at] = process.argv.slice(2);
const seen = (emitter) =>
  new Promise((ok) =>
    emitter.on('error', (e) =>
      ok(`${e.code} ${e.syscall} ${e.message.replace(path.dirname(e.address ?? ''), '<dir>')}`),
    ),
  );

if (role === 'server') {
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    process.send(
      `connection ${JSON.stringify([socket.remoteAddress, socket.remoteFamily, socket.localAddress])}`,
    );
    socket
      .setEncoding('utf8')
      .on('data', (d) => (d === 'hold' ? process.send('holding') : socket.write(`echo ${d}`)));
    socket.on('end', () => socket.end('bye')).on('error', () => {}); // a killed client: EPIPE
  });
  server.on('error', (e) => process.send(e.code));
  server.listen(at, () => process.send(`listening ${server.address() === at}`));
  process.on('message', () =>
    server.close(() => {
      process.send('closed');
      process.disconnect();
    }),
  );
} else if (role === 'client') {
  net.connect(at).on('connect', function () {
    this.write('hold');
  });
} else if (role === 'unref') {
  // Only its connect holds this process: it leaves while connected, as tsx's child does.
  net
    .connect(at)
    .unref()
    .on('connect', () => process.send('connected'));
} else if (role === 'last') {
  // Refused options hold nothing; a write does, past `unref()`, until it is out.
  for (const bad of [{ timeout: -1 }, { signal: {} }])
    try {
      net.connect({ path: at, ...bad });
    } catch {}
  net.connect(at, function () {
    this.unref().end(Buffer.alloc(2_000_000));
  });
} else if (stopped.includes(role)) {
  // Nothing under way: a write kept back by `cork()`, a side that ended, a reader that stopped.
  setTimeout(() => process.exit(42), 1500).unref();
  const socket = net.connect({ path: at, allowHalfOpen: role === 'half-open' });
  if (role === 'paused') socket.pause();
  if (role === 'half-open') socket.resume();
  if (role === 'corked')
    socket.unref().on('connect', () => {
      socket.cork();
      socket.write('x');
    });
} else if (role === 'exit') {
  net.connect(at, () => process.exit());
} else if (role === 'end, exit') {
  net.connect(at, function () {
    this.end('bytes');
    process.exit();
  });
} else if (role === 'end, tick, exit') {
  net.connect(at, function () {
    this.end('bytes');
    process.nextTick(() => process.exit());
  });
} else if (role === 'flood') {
  // Writes to a reader that is busy, then does not read, then reads.
  const socket = net.connect(at);
  let sent = 0;
  const write = () => {
    for (let room = true; room && sent < FLOOD; sent++)
      room = socket.write(Buffer.alloc(16384, sent));
    if (sent === FLOOD) socket.end();
  };
  socket.on('connect', () => {
    write();
    process.send('held back');
  });
  socket.on('drain', write);
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-'));
  const file = path.join(dir, 'a.sock');
  const start = async (...args) => {
    const child = fork(fileURLToPath(import.meta.url), args);
    return [child, (await once(child, 'message'))[0]];
  };
  console.log('nobody:', await seen(net.connect(file)));
  let [server, said] = await start('server', file);
  console.log(
    said,
    '| exists',
    fs.existsSync(file),
    'socket',
    fs.statSync(file).isSocket(),
    'file',
    fs.statSync(file).isFile(),
    'dir',
    fs.readdirSync(dir),
  );
  try {
    fs.chmodSync(file, 0o600);
    console.log('chmod ok');
  } catch (e) {
    console.log('chmod', e.code);
  }
  try {
    fs.readFileSync(file);
  } catch (e) {
    console.log('read', e.code);
  }
  const socket = net.createConnection({ path: file }).setEncoding('utf8');
  console.log('connecting', socket.connecting, socket.pending);
  const greeted = once(server, 'message');
  await once(socket, 'connect');
  console.log('connected', (await greeted)[0], socket.remoteAddress, socket.readyState);
  socket.write('hey');
  console.log((await once(socket, 'data'))[0]);
  socket.end('last');
  let rest = '';
  socket.on('data', (d) => {
    rest += d;
  });
  await once(socket, 'close');
  console.log('half closed:', rest);
  console.log('second listen:', await seen(net.createServer().listen(file)));

  const open = net.connect(file);
  await Promise.all([once(open, 'connect'), once(server, 'message')]);
  const ended = new Promise((ok) => {
    open.on('error', (e) => ok(e.code)).on('close', () => ok('close'));
    open.resume();
  });
  server.kill('SIGKILL');
  await once(server, 'exit');
  console.log('server killed: client', await ended, '| exists', fs.existsSync(file));
  console.log('stale:', await seen(net.connect(file)));
  console.log('listen on stale:', await seen(net.createServer().listen(file)));
  fs.rmSync(file, { force: true });
  [server, said] = await start('server', file);
  console.log('after rm:', said);
  const held = once(server, 'message');
  const [client] = [fork(fileURLToPath(import.meta.url), ['client', file])];
  await held;
  console.log((await once(server, 'message'))[0]);
  client.kill('SIGKILL');
  await once(client, 'exit');
  server.send('close');
  console.log((await once(server, 'message'))[0], '| exists', fs.existsSync(file));
  await once(server, 'exit');
  const idle = fork(fileURLToPath(import.meta.url), ['unref', file]);
  const here = net.createServer((socket) => socket.resume());
  await new Promise((ok) => here.listen(file, ok));
  const [connected] = await once(idle, 'message');
  console.log('unref:', connected, (await once(idle, 'exit'))[0]);
  here.close();
  await once(here, 'close');

  const counts = net.createServer().listen(file);
  await once(counts, 'listening');
  for (const last of ['last', 'exit', 'end, exit', 'end, tick, exit']) {
    const child = fork(fileURLToPath(import.meta.url), [last, file]);
    const left = once(child, 'exit').then(([code]) => [code, Date.now()]);
    const [socket] = await once(counts, 'connection');
    let bytes = 0;
    // Read late: more than its buffer is still to come.
    setTimeout(
      () =>
        socket.on('data', (d) => {
          bytes += d.length;
        }),
      100,
    );
    await once(socket, 'close');
    const closed = Date.now();
    const [code, at] = await left;
    console.log(`${last}:`, bytes, 'code', code, 'heard at once', closed - at < 1000);
  }
  counts.close();
  await once(counts, 'close');

  let kind;
  const leaves = net.createServer((socket) => {
    socket.on('error', () => {}).resume(); // left with bytes unread
    if (kind === 'half-open') socket.end();
    if (kind === 'full') socket.write(Buffer.alloc(145_000));
  });
  await new Promise((ok) => leaves.listen(file, ok));
  for (kind of stopped) {
    const child = fork(fileURLToPath(import.meta.url), [kind, file]);
    console.log(`${kind}:`, (await once(child, 'exit'))[0]);
  }
  leaves.close();
  await once(leaves, 'close');

  let reader;
  const slow = net.createServer((socket) => {
    reader = socket.pause();
  });
  await new Promise((ok) => slow.listen(file, ok));
  const flood = fork(fileURLToPath(import.meta.url), ['flood', file]);
  await once(flood, 'message');
  for (const until = Date.now() + 300; Date.now() < until; );
  await new Promise((ok) => setTimeout(ok, 300));
  const buffered = reader.readableLength;
  const taken = Buffer.concat(await reader.toArray());
  const inOrder = taken.every((byte, i) => byte === (i >> 14) % 256);
  console.log('flood:', buffered <= 2 * 65536, taken.length / 16384, inOrder);
  slow.close();
  await once(slow, 'close');
  fs.writeFileSync(file, 'text');
  console.log(
    'a plain file: listen',
    await seen(net.createServer().listen(file)),
    '/ connect',
    await seen(net.connect(file)),
  );
  console.log(
    'no directory:',
    await seen(net.createServer().listen(path.join(dir, 'x', 'a.sock'))),
  );
  fs.rmSync(dir, { recursive: true });
}
