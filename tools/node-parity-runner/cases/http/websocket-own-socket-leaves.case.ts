import type { ParityCase } from '../../src/types.ts';

const program = `
    const http = require('node:http');
    const net = require('node:net');
    const { setTimeout: nap } = require('node:timers/promises');
    const head = 'GET / HTTP/1.1\\r\\nHost: h\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n' +
      'Sec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\n\\r\\n';
    const answers = {
      'opens late': (k) => k.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n' +
        'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n'),
      'refuses late': (k) => k.end('HTTP/1.1 401 No\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n'),
      'says nothing': () => {},
    };
    const ways = {
      destroy: (c) => c.destroy(),
      'destroy(error)': (c) => c.destroy(new Error('mine')),
      'end and destroy': (c, told) => { c.end(told); setTimeout(() => c.destroy(), 20); },
    };
    (async () => {
      for (const [does, answer] of Object.entries(answers))
        for (const [leaves, leave] of Object.entries(ways)) {
          const seen = [];
          let told = 0;
          const server = http.createServer(() => seen.push('request'));
          const upgraded = new Promise((done) => server.on('upgrade', (q, k) => {
            k.on('error', () => {}).resume();
            const ended = new Promise((over) => k.on('end', over));
            done({ k, ended });
          }));
          await new Promise((done) => server.listen(0, '127.0.0.1', done));
          const c = net.connect(server.address().port, '127.0.0.1');
          c.on('data', () => seen.push('data')).on('end', () => seen.push('end')).on('error', (e) => seen.push(e.message));
          const closed = new Promise((done) => c.on('close', (failed) => { seen.push('close ' + failed); done(); }));
          c.write(head, () => told++);
          const { k, ended } = await upgraded;
          leave(c, () => told++);
          await closed;
          await ended;
          if (!k.destroyed) answer(k);
          await nap(30);
          console.log(leaves + ', the server ' + does + ':', seen.join(', '), '| told', told);
          server.close();
        }
      console.log('nothing holds it');
    })();
`;

/**
 * The program leaves while the WebSocket handshake it wrote waits for its answer: its server hears the end, each
 * callback comes once, the process ends by itself.
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  expected: /nothing holds it\nexit 0/,
  setup: { files: { 'program.cjs': program } },
  code: `
    const { fork } = require('node:child_process');
    const child = fork('program.cjs', { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (out += data));
    child.on('close', (code) => console.log(out + 'exit ' + code));
  `,
};
export default c;
