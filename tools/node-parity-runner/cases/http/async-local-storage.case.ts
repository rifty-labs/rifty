import type { ParityCase } from '../../src/types.ts';

// A request-scoped store under 40 concurrent requests, each suspended on timers, files and streams.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  cwd: '/work',
  setup: { files: { 'work/data.txt': 'abc', 'data.txt': 'abc' } },
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { once } = require('node:events');
    const fs = require('node:fs/promises');
    const http = require('node:http');
    const timers = require('node:timers/promises');
    const S = new AsyncLocalStorage();
    const finished = [];
    const server = http.createServer((q, s) => S.run(q.url, async () => {
      s.on('finish', () => finished.push(S.getStore() === q.url));
      const seen = [];
      await timers.setTimeout(Math.random() * 4);
      let body = '';
      q.on('data', (c) => { seen.push(S.getStore()); body += c; });
      await once(q, 'end');
      seen.push(S.getStore());
      await fs.readFile('data.txt');
      await Promise.all([1, 2].map(async () => { await timers.setTimeout(1); seen.push(S.getStore()); }));
      s.end(body + ':' + seen.length + ':' + seen.every((x) => x === q.url));
    }));
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      const ask = (i) => new Promise((resolve, reject) => {
        const q = http.request({ host: '127.0.0.1', port, path: '/' + i, method: 'POST' }, (m) => {
          let b = '';
          m.on('data', (c) => (b += c));
          m.on('end', () => resolve(b));
        });
        q.on('error', reject);
        q.end('n' + i);
      });
      const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => ask(i)));
      console.log(answers.join(' '));
      await timers.setTimeout(20);
      console.log(finished.length, finished.every(Boolean), S.getStore());
      server.close();
    });
  `,
} satisfies ParityCase;
