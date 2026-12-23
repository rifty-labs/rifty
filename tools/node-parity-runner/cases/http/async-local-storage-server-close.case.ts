import type { ParityCase } from '../../src/types.ts';

// `server.close()` by one request while another is open: Node tells it in the store of the last one
// to end, rifty in none; never in the closer's. With nothing open, the closer's.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage(), g = () => S.getStore();
    const get = (port, path) => new Promise((r) => http.get({ host: '127.0.0.1', port, path, agent: false }, (m) => m.on('end', r).resume()));
    class Service extends require('node:net').Server { open() { return 'own'; } }
    console.log(new Service().open());
    const server = http.createServer((q, s) => S.run(q.url, async () => {
      if (q.url === '/a') await get(server.address().port, '/b');
      else server.on('close', () => console.log('the closer', g() === '/b')).close(() => console.log('the closer', g() === '/b'));
      s.end();
    }));
    server.listen(0, '127.0.0.1', async () => {
      await get(server.address().port, '/a');
      const idle = http.createServer();
      idle.listen(0, '127.0.0.1', () => S.run('idle', () => idle.close(() => console.log(g()))));
      const raw = require('node:net').createServer((k) => k.on('data', () => {
        S.run('/b', () => raw.close(() => { console.log('net, the closer', g() === '/b'); }));
        setTimeout(() => k.end('HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n'), 5);
      }));
      raw.listen(0, '127.0.0.1', () => get(raw.address().port, '/'));
    });
  `,
} satisfies ParityCase;
