import type { ParityCase } from '../../src/types.ts';

// `server.close()` while a connection is open: Node tells it in the store of the last one to end;
// never in the closer's, even when every answer has been given. With nothing open, the closer's.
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
      for (const head of [undefined, { 'Content-Length': 1 }]) {
        const given = http.createServer((q, s) => S.run('serve', () => {
          if (head) s.writeHead(200, head);
          s.end('x');
          S.run('admin', () => given.close(() => console.log('answer given, the closer', g() === 'admin')));
        }));
        given.listen(0, '127.0.0.1', () => get(given.address().port, '/'));
        await require('node:events').once(given, 'close');
      }
      const written = http.createServer((q, s) => S.run('serve', () => {
        s.writeHead(200, { 'Content-Length': 1 });
        S.run('admin', () => { written.close(() => console.log('answer written, the closer', g() === 'admin')); s.write('x'); });
        setTimeout(() => s.end(), 5);
      }));
      written.listen(0, '127.0.0.1', () => get(written.address().port, '/'));
      await require('node:events').once(written, 'close');
      // The write's callback is on its way when the answer ends; the upload never does.
      const stalled = http.createServer((q, s) => S.run('serve', () => {
        q.on('error', () => {});
        s.on('finish', () => console.log('finish', g())).on('close', () => console.log('response', g()));
        S.run('admin', () => { stalled.close(() => console.log('stalled', g())); s.write('x', () => console.log('write', g())); });
        S.run('last', () => s.end());
      }));
      stalled.listen(0, '127.0.0.1', () => {
        const post = http.request({ host: '127.0.0.1', port: stalled.address().port, method: 'POST', agent: false }, (m) => m.on('end', () => post.destroy()).resume());
        post.on('error', () => {}).write('half');
      });
      await require('node:events').once(stalled, 'close');
      // One turn's writes and its end leave together: the callbacks and 'finish' share the store.
      const together = http.createServer((q, s) => S.run('serve', () => {
        s.on('finish', () => console.log('finish', g())).on('close', () => console.log('response', g()));
        S.run('admin', () => s.write('x', () => { console.log('write', g()); if (q.url === '/enter') S.enterWith('entered'); }));
        S.run('last', () => s.end('y', () => console.log('end', g())));
      }));
      together.listen(0, '127.0.0.1');
      await require('node:events').once(together, 'listening');
      for (const path of ['/', '/enter']) await get(together.address().port, path);
      together.close();
      // A turn's writes that left before the end share the first one's store, though the client reads later.
      const early = http.createServer((q, s) => S.run('serve', () => {
        s.on('finish', () => console.log('finish', g()));
        S.run('admin', () => { for (let i = 0; i < 20; i++) s.write(Buffer.alloc(16384), () => console.log('write', g())); });
        S.run('child', () => s.write(Buffer.alloc(80000), () => console.log('write', g())));
        setTimeout(() => S.run('last', () => s.end('y', () => console.log('end', g()))), 5);
      }));
      early.listen(0, '127.0.0.1', () => http.get({ host: '127.0.0.1', port: early.address().port, agent: false }, (m) => setTimeout(() => m.on('end', () => early.close()).resume(), 60)));
      await require('node:events').once(early, 'close');
      const raw = require('node:net').createServer((k) => k.on('data', () => {
        S.run('/b', () => raw.close(() => { console.log('net, the closer', g() === '/b'); }));
        setTimeout(() => k.end('HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n'), 5);
      }));
      raw.listen(0, '127.0.0.1', () => get(raw.address().port, '/'));
    });
  `,
} satisfies ParityCase;
