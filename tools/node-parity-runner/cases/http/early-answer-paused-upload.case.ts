/** A server in another process answers an upload and reads no more of it: its keep-alive limit ends the client's connection. */
import type { ParityCase } from '../../src/types.ts';

const server = `
const http = require('node:http');
const server = http.createServer((req, res) => {
  let read = 0;
  let stop = 0;
  req.on('data', (chunk) => {
    read += chunk.length;
    if (read < stop) return;
    req.pause();
    if (!res.writableEnded) {
      res.statusCode = 413;
      res.end('limit');
    }
    // 13 pauses of 200 ms, 1 MB apart: 2.6 s in all against a limit of 2 s, never idle much over a tenth.
    if (req.url === '/slow') {
      stop += 1000000;
      process.send({ step: true });
      setTimeout(() => req.resume(), 200);
    }
  });
  req.on('end', () => process.send({ path: req.url, line: 'read to the end ' + (read === 12000000) }));
});
// The limit: this and keepAliveTimeoutBuffer, 1 s.
server.keepAliveTimeout = 1000;
process.on('message', (word) => {
  if (word === 'held') return void process.send({ held: process.getActiveResourcesInfo().join() });
  server.close();
  process.disconnect();
});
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
    let slowIsRead;
    const slow = new Promise((resolve) => { slowIsRead = resolve; });
    // 6 s with no step: a slow machine is not a hang. Says who is still there, and what holds the server.
    let client;
    const hung = setTimeout(() => {
      const there = () => 'server ' + server.exitCode + ', client ' + client?.exitCode + ', read ' + lines.join();
      const give = (held) => {
        clearTimeout(silent);
        clearTimeout(hung);
        console.log('hung: ' + there() + '; the server holds ' + held);
        server.kill('SIGKILL');
        client?.kill('SIGKILL');
      };
      server.on('message', ({ held }) => { if (held !== undefined) give(held); });
      server.send('held');
      const silent = setTimeout(give, 1000, 'its thread');
    }, 6000);
    server.on('message', ({ port, path, line, step, held }) => {
      hung.refresh();
      if (step || held !== undefined) return;
      if (line) {
        lines.push(line);
        if (path === '/slow') slowIsRead();
        return;
      }
      const run = (path) => new Promise((resolve) => {
        client = fork('client.cjs', [String(port), path], { silent: true });
        let output = '';
        client.stdout.on('data', (chunk) => { output += chunk; });
        client.stderr.on('data', (chunk) => { output += chunk; });
        client.on('close', (code) => { hung.refresh(); resolve(path + ' ' + output + 'exit ' + code); });
      });
      (async () => {
        console.log(await run('/paused'));
        console.log(await run('/slow'));
        // The client may leave before the server has read the last of it.
        await slow;
        clearTimeout(hung);
        console.log(lines.join());
        server.send('stop');
      })();
    });
  `,
};

export default c;
