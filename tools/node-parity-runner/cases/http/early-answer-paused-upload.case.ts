/** A server in another process answers an upload and reads no more of it: its keep-alive limit ends the client's connection. */
import type { ParityCase } from '../../src/types.ts';

const server = `
const http = require('node:http');
const server = http.createServer((req, res) => {
  let read = 0;
  let answered = false;
  req.on('data', (chunk) => {
    read += chunk.length;
    if (answered) return;
    answered = true;
    req.pause();
    res.statusCode = 413;
    res.end('limit');
    // Slower than the limit in all, never idle for as long.
    if (req.url === '/slow') {
      req.pause();
      let pauses = 0;
      const more = setInterval(() => {
        req.resume();
        if (++pauses === 8) return clearInterval(more);
        setImmediate(() => pauses < 8 && req.pause());
      }, 300);
    }
  });
  req.on('end', () => process.send({ line: 'read to the end ' + (read === 12000000) }));
});
server.keepAliveTimeout = 100;
process.on('message', () => { server.close(); process.disconnect(); });
server.listen(0, () => process.send({ port: server.address().port }));
`;

const client = `
const http = require('node:http');
const [port, path] = process.argv.slice(2);
const req = http.request({ port, path, method: 'POST' }, (res) => {
  let body = '';
  res.on('data', (chunk) => { body += chunk; });
  res.on('end', () => console.log(res.statusCode, body));
});
// Node tells the request of the reset; rifty's has finished by then (net/http-client-write-accounting).
req.on('error', () => {});
req.end(Buffer.alloc(12000000));
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  drainCapMs: 15_000,
  setup: { files: { 'server.cjs': server, 'client.cjs': client } },
  code: `
    const { fork } = require('node:child_process');
    const server = fork('server.cjs');
    const lines = [];
    server.on('message', ({ port, line }) => {
      if (line) return void lines.push(line);
      const run = (path) => new Promise((resolve) => {
        const client = fork('client.cjs', [String(port), path], { silent: true });
        let output = '';
        client.stdout.on('data', (chunk) => { output += chunk; });
        client.stderr.on('data', (chunk) => { output += chunk; });
        const hung = setTimeout(() => { output += 'hung '; client.kill('SIGKILL'); }, 6000);
        client.on('close', (code) => { clearTimeout(hung); resolve(path + ' ' + output + 'exit ' + code); });
      });
      (async () => {
        console.log(await run('/paused'));
        console.log(await run('/slow'));
        await new Promise((resolve) => setTimeout(resolve, 200));
        console.log(lines.join());
        server.send('stop');
      })();
    });
  `,
};

export default c;
