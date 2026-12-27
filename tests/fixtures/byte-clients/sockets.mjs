import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';

const [, file, mode, given] = process.argv;
const answer = (text) => /late|own/.test(text) && console.log('answer');
const ask = (port, told = answer) => {
  const socket = net.connect(port, 'localhost');
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  return socket.setEncoding('latin1').on('data', told);
};

if (mode === 'server') {
  createServer((_req, res) => setTimeout(() => res.end('late'), 300)).listen(0, function () {
    process.send(this.address().port);
  });
} else if (mode === 'held') {
  // Nothing but the socket holds the process.
  ask(given);
} else if (mode === 'let go') {
  ask(given).unref();
} else {
  const server = createServer((_req, res) => res.end('own'));
  await once(server.listen(0), 'listening');
  const start = performance.now();
  const socket = ask(server.address().port);
  await once(socket, 'connect');
  // Its own server is looked for nowhere else.
  console.log('connected', performance.now() - start < 300 ? 'at once' : 'late');
  await once(socket, 'close');
  process.once('uncaughtException', (error) => console.log('uncaught', error.message));
  let thrown = false;
  const careless = ask(server.address().port, () => {
    if (thrown) return;
    thrown = true;
    throw new Error('from a listener');
  });
  await once(careless, 'close');
  // Longer than a socket waits for a server that speaks first.
  const late = net.connect(server.address().port).on('data', answer).setEncoding('latin1');
  await new Promise((resolve) => setTimeout(resolve, 5500));
  late.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  await once(late, 'close');
  server.close();

  const child = fork(file, ['server']);
  const [port] = await once(child, 'message');
  for (const client of ['held', 'let go'])
    await new Promise((resolve) =>
      execFile(process.execPath, [file, client, port], (error, stdout, stderr) => {
        console.log([client, error?.code ?? 0, JSON.stringify(stdout), stderr].join(' '));
        resolve();
      }),
    );
  const kept = net.connect(port, 'localhost').setEncoding('latin1');
  for (const time of ['first', 'second']) {
    let text = '';
    kept.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
    while (!text.includes('\r\n0\r\n\r\n') && !text.endsWith('late'))
      text += (await once(kept, 'data'))[0];
    console.log(time, 'answer on one connection');
  }
  kept.destroy();
  const idle = net.connect(port, 'localhost', () => child.kill()).resume();
  await once(idle, 'end');
  console.log('the end of its server');
}
