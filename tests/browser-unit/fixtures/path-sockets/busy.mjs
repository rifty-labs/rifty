// A client finds the entry at once, while the server's thread is still busy.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const file = `${process.cwd()}/busy.sock`;
if (process.argv[2] === 'server') {
  const server = net.createServer((socket) => socket.end('answered'));
  server.listen(file).on('connection', () => server.close());
  for (const until = Date.now() + 700; Date.now() < until; );
} else {
  const server = fork(fileURLToPath(import.meta.url), ['server']);
  while (!fs.existsSync(file)) await new Promise((ok) => setTimeout(ok, 1));
  net
    .connect(file)
    .on('data', (d) => console.log(String(d)))
    .on('error', (e) => {
      console.log(e.code);
      server.kill();
    });
}
