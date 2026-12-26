import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';

const [, file, mode, given] = process.argv;
const ask = (port, path = '/') => {
  const socket = net.connect(port, 'localhost');
  socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
  socket.setEncoding('latin1').on('data', (text) => /late|own/.test(text) && console.log('answer'));
  return socket;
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
  child.kill();
}
