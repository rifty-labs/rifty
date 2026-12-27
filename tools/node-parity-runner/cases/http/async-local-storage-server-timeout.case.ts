import type { ParityCase } from '../../src/types.ts';

// `'timeout'` of a request, its response and their socket is heard in the store of the `setTimeout()`,
// though a write of another store started the wait again. Once it fired, in that of the write.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage();
    const running = setInterval(() => {}, 1000);
    const setters = {
      '/request': (req, res, heard) => req.setTimeout(60, heard),
      '/response': (req, res, heard) => res.setTimeout(60, heard),
      '/socket': (req, res, heard) => req.socket.setTimeout(60, heard),
      '/twice': (req, res, heard) => {
        res.once('timeout', () => {
          console.log(req.url, 'first', S.getStore());
          res.once('timeout', heard);
          setTimeout(() => S.run('second writer', () => res.write('y')), 20);
        });
        res.setTimeout(60);
      },
    };
    const server = http.createServer((req, res) => {
      S.run('setter', () => setters[req.url](req, res, () => {
        console.log(req.url, 'timeout', S.getStore());
        S.run('ender', () => res.end());
      }));
      setTimeout(() => S.run('writer', () => res.write('x')), 20);
    });
    server.listen(0, async () => {
      for (const path of Object.keys(setters))
        await new Promise((done) => http.get({ port: server.address().port, agent: false, path }, (res) => res.resume().on('close', done)));
      server.close();
      clearInterval(running);
    });
  `,
} satisfies ParityCase;
