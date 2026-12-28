// Clients of a server in another process that computes, or gives its port up, before it answers them.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const [name, port, leave] = process.argv.slice(2);
const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
const spin = (ms) => {
  for (const until = Date.now() + ms; Date.now() < until; );
};

if (leave) {
  // How long a start takes is no part of what is asked here.
  process.send('ready');
  await once(process, 'message');
  // It asked whether the port is open, and is done.
  const s = net.connect(Number(port), HOST, () => {
    if (leave === 'stay') s.write('mail', () => process.send('written'));
    else if (leave === 'end') s.end().unref();
    else s.destroy();
  });
} else if (name) {
  let connections = 0;
  let bytes = 0;
  /** What the last connection told. */
  let told = [];
  const serve = (text, at, listening) => {
    if (text === 'site')
      return http.createServer((_, res) => res.end()).listen(at, HOST, listening);
    const server = net.createServer((s) => {
      connections++;
      const mine = [];
      told = mine;
      for (const event of ['data', 'end', 'error', 'close'])
        s.on(event, (e) =>
          mine.push(
            event === 'data'
              ? `${e}`.slice(0, 9)
              : [event, e?.syscall, e?.code].filter(Boolean).join(' '),
          ),
        );
      s.on('error', () => {}).on('data', (d) => {
        bytes += d.length;
      });
      if (text === 'http')
        s.once('data', () => s.end('HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nhi'));
      else if (text === 'deaf') s.pause().write('x');
      else s.end(text);
    });
    // Waits for the port to be free.
    server.on('error', () => setTimeout(() => server.listen(at, HOST), 20));
    return server.listen(at, HOST, listening);
  };
  let server = serve(name, Number(port ?? 0), () => process.send(server.address().port));
  const orders = {
    count: () => process.send(`${connections} ${bytes}`),
    last: () => process.send(told.join(' ')),
    spin: (ms) => process.send('busy', () => spin(ms)),
    // One turn: nobody was let in between.
    move: () =>
      process.send('busy', () => {
        spin(500);
        const at = server.address().port;
        server.close();
        server = serve('the next one', at);
      }),
  };
  process.on('message', ([order, arg]) => orders[order](arg));
} else {
  const start = async (...args) => {
    const child = fork(fileURLToPath(import.meta.url), args);
    child.port = (await once(child, 'message'))[0];
    child.ask = async (...order) => {
      child.send(order);
      return (await once(child, 'message'))[0];
    };
    return child;
  };
  const open = (at) => {
    const socket = net.connect(at, HOST);
    const list = [];
    let text = '';
    for (const event of ['end', 'error', 'close'])
      socket.on(event, (e) =>
        list.push([event, e?.syscall, e?.code ?? e].filter(Boolean).join(' ')),
      );
    socket.on('data', (d) => {
      text += d;
    });
    socket.over = new Promise((ok) => socket.on('close', ok));
    socket.told = () => `${list.join(', ')} | ${text}`;
    return socket;
  };
  const connect = async (at) => {
    const socket = open(at);
    await once(socket, 'connect');
    return socket;
  };

  const a = await start('a');
  await a.ask('spin', 1500);
  const began = Date.now();
  let s = await connect(a.port);
  // The kernel takes them, whatever the server does.
  let full = 0;
  await Promise.all(
    Array.from({ length: 8 }, () => {
      const written = new Promise((ok) => s.write(Buffer.alloc(8192), ok));
      if (s.writableNeedDrain) full++;
      return written;
    }),
  );
  console.log('written while it computes:', full, Date.now() - began < 1000);
  s.destroy();
  await s.over;
  console.log('and gone:', s.told(), Date.now() - began < 1000);
  let had = 0;
  const drained = async (bytes) => {
    while (Number((await a.ask('count')).split(' ')[1]) < bytes) await soon(5);
    had = bytes;
  };
  await drained(65_536);

  await a.ask('spin', 1000);
  s = await connect(a.port);
  let sent = 0;
  do sent += 65_536;
  while (s.write(Buffer.alloc(65_536)));
  console.log('it takes no more of a flood:', sent > 1e6 && sent < 2e7, Date.now() - began < 5000);
  await s.over;
  await drained(65_536 + sent);

  // Killed before the server answers: with an answer unread its end would be a reset. So it starts
  // before the server computes, however long a start takes.
  const doomed = fork(fileURLToPath(import.meta.url), ['', a.port, 'stay']);
  await once(doomed, 'message');
  await a.ask('spin', 1000);
  doomed.send('go');
  await once(doomed, 'message');
  doomed.kill('SIGKILL');
  let last;
  // An end that never comes is told by the line below, not by a program that hangs.
  const until = Date.now() + 20_000;
  do last = await a.ask('last');
  while (!(last.startsWith('mail') && last.endsWith('close')) && Date.now() < until);
  console.log('its client was killed:', last);

  await a.ask('move');
  s = await connect(a.port);
  s.write('x');
  await s.over;
  console.log('listened anew:', s.told());
  console.log('it had', (await a.ask('count')) === `3 ${had + 4}`);
  s = await connect(a.port);
  await s.over;
  console.log('a new client:', s.told());

  // The kernel has it from the next tick on; this program hears of it later than of the next server.
  const site = await start('site');
  for (const child of [a, site]) {
    await child.ask('move');
    s = open(child.port);
    const { connecting } = s;
    process.nextTick(spin, 1000);
    await s.over;
    console.log('listened anew before the client knew:', connecting, s.told());
  }
  site.kill();

  await a.ask('spin', 60_000);
  const left = await Promise.all(
    ['destroy', 'end'].map(async (how) => {
      const child = fork(fileURLToPath(import.meta.url), ['', a.port, how]);
      await once(child, 'message');
      child.send('go');
      return Promise.race([once(child, 'exit'), soon(5000)]);
    }),
  );
  console.log('left:', ...left.flat());
  s = await connect(a.port);
  const next = start('b', a.port);
  await soon(100);
  a.kill('SIGKILL');
  await s.over;
  console.log('killed:', s.told());
  const b = await next;
  console.log('the next process had', await b.ask('count'));
  s = await connect(b.port);
  await s.over;
  console.log('its own client:', s.told());
  b.kill();

  // It has gone with a reset before the server lets it in, which hears that as it writes.
  const deaf = await start('deaf');
  await deaf.ask('spin', 500);
  s = await connect(deaf.port);
  s.write(Buffer.alloc(300_000));
  s.resetAndDestroy();
  const heard = Date.now() + 20_000;
  do last = await deaf.ask('last');
  while (!last.endsWith('close') && Date.now() < heard);
  console.log('reset before it was let in:', last);
  deaf.kill();

  const web = await start('http');
  await web.ask('spin', 300);
  s = net.connect(web.port, HOST);
  await once(s, 'connect');
  const request = http.get({ port: web.port, createConnection: () => s });
  const [answer] = await once(request, 'response');
  console.log('a request:', answer.statusCode, String((await answer.toArray())[0]));
  console.log('it had', (await web.ask('count')).split(' ')[0]);
  web.kill();
}
