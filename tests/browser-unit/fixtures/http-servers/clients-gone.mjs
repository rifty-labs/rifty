import { spawn } from 'node:child_process';
import http from 'node:http';

/** Clients that leave without a word: one exits in the middle of a stream, the others are killed. */
const port = 4395;
const [, self, role] = process.argv;
if (role === 'reads') {
  http.get({ port, path: '/reads' }, (res) => res.once('data', () => process.exit(0)));
} else if (role === 'waits') {
  http.get({ port, path: '/waits' }).on('error', () => {});
} else if (role === 'socket') {
  new WebSocket(`ws://localhost:${port}/`);
} else {
  const clients = {};
  const gone = [];
  const left = (name) => {
    if (gone.push(name) < 3) return;
    console.log('left', gone.sort().join());
    server.close(() => console.log('closed'));
  };
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1);
    res.on('close', () => left(name));
    if (name === 'reads') res.write('first');
    else clients[name].kill('SIGKILL');
  });
  server.on('upgrade', (_req, socket) => {
    socket.on('error', () => {}).on('close', () => left('socket'));
    socket.on('end', () => socket.end()).resume();
    clients.socket.kill('SIGKILL');
  });
  server.listen(port, () => {
    for (const name of ['reads', 'waits', 'socket'])
      clients[name] = spawn(process.execPath, [self, name]);
  });
}
