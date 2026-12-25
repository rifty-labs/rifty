import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { get } from './get.mjs';

/** `/quit` closes its server and answers after that, a request `/slow` still open; asked for by another process. */
const port = 4394;
if (process.argv[2] === 'client') {
  const slow = get(port, '/slow');
  await new Promise((resolve) => setTimeout(resolve, 300));
  console.log('quit', await get(port, '/quit'));
  console.log('slow', await slow);
} else {
  let closed = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/quit')
      server.close(() => {
        closed = true;
      });
    setTimeout(() => res.end(`answered ${req.url}`), req.url === '/slow' ? 1500 : 200).unref();
  });
  server.listen(port, () => {
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'client'], { stdio: 'inherit' });
  });
  process.on('exit', () => console.log(`exit, closed ${closed}`));
}
