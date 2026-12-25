import type { ParityCase } from '../../src/types.ts';

// Writes behind a reader that waits: each callback, 'finish' and 'close' has the store the bytes
// left in. The amounts stay under what a kernel's socket buffers take.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage(), some = Buffer.alloc(100000);
    const programs = {
      'a turn each': (q, s, w) => {
        w('A', some);
        setTimeout(() => w('B', some), 5);
        setTimeout(() => { w('C', some); setTimeout(() => S.run('E', () => s.end()), 5); }, 10);
      },
      'one turn, sent by end()': (q, s, w) => {
        s.write(some); s.write(some);
        setTimeout(() => { w('B', 'b'); w('C', 'c'); S.run('E', () => s.end('e')); }, 10);
      },
      'corked by the program': (q, s, w) => {
        s.write(some);
        setTimeout(() => {
          q.socket.cork(); w('B', 'b'); S.run('U', () => q.socket.uncork());
          setTimeout(() => S.run('E', () => s.end()), 5);
        }, 10);
      },
    };
    (async () => {
      for (const [name, program] of Object.entries(programs)) {
        const seen = [];
        const server = http.createServer((q, s) => {
          for (const e of ['finish', 'close']) s.on(e, () => seen.push(e + ' ' + S.getStore()));
          program(q, s, (store, bytes) => S.run(store, () => s.write(bytes, function () { seen.push(store + ' ' + S.getStore() + (this && 'run' in this ? ' holder' : '')); })));
        });
        await new Promise((ok) => server.listen(0, ok));
        const length = await new Promise((ok) => http.get({ port: server.address().port, agent: false }, (m) => {
          let n = 0;
          setTimeout(() => m.on('data', (c) => (n += c.length)).on('end', () => ok(n)), 60);
        }));
        await new Promise((ok) => server.close(ok));
        console.log(name, length, seen.join(', '));
      }
    })();
  `,
} satisfies ParityCase;
