import { spawn } from 'node:child_process';
import http from 'node:http';

/** Clients that leave without a word: one exits in the middle of a stream, one is killed. */
const port = 4395;
const [, self, role] = process.argv;
if (role === 'reads') {
  http.get({ port, path: '/reads' }, (res) => res.once('data', () => process.exit(0)));
} else if (role === 'waits') {
  http.get({ port, path: '/waits' }).on('error', () => {});
} else {
  const clients = {};
  const gone = [];
  const left = (name) => {
    if (gone.push(name) < 2) return;
    console.log('left', gone.sort().join());
    server.close(() => console.log('closed'));
  };
  const server = http.createServer((req, res) => {
    const name = req.url.slice(1);
    res.on('close', () => left(name));
    if (name === 'reads') res.write('first');
    else clients[name].kill('SIGKILL');
  });
  server.listen(port, () => {
    for (const name of ['reads', 'waits']) clients[name] = spawn(process.execPath, [self, name]);
  });
}
