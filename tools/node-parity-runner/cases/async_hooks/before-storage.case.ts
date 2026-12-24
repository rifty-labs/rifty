import type { ParityCase } from '../../src/types.ts';

// A callback given before the program first reads `AsyncLocalStorage` runs in no store, whoever's
// `run` makes it run.
const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const fs = require('node:fs');
    const http = require('node:http');
    const { PassThrough } = require('node:stream');
    const zlib = require('node:zlib');
    let S;
    const seen = {};
    const see = (name) => () => { (seen[name] ??= []).push(String(S?.getStore())); };
    const later = (ms) => new Promise((r) => setTimeout(r, ms));

    let settle;
    new Promise((r) => { settle = r; }).then(see('promise'));
    setTimeout(see('timer'), 20);
    const again = setInterval(see('interval'), 15);
    const refreshed = setTimeout(see('refreshed'), 10);
    fs.readFile(__filename, see('readFile'));
    const zip = zlib.createDeflate();
    zip.on('data', see('zlib'));
    const pass = new PassThrough();
    pass.on('data', see('stream'));
    const server = http.createServer((req, res) => {
      see('request')();
      res.on('finish', see('finish'));
      setImmediate(() => { see('in request')(); res.end('ok'); });
    });
    server.on('close', see('close'));
    server.listen(0, '127.0.0.1', async () => {
      const hooks = require('node:async_hooks');
      const iterator = Array.prototype[Symbol.iterator];
      let walked = 0;
      Array.prototype[Symbol.iterator] = function () { walked++; return iterator.call(this); };
      S = new hooks.AsyncLocalStorage();
      Array.prototype[Symbol.iterator] = iterator;
      console.log('replaced iterator called', walked);
      await S.run('own', async () => {
        settle();
        refreshed.refresh();
        zip.end('x');
        pass.write('x');
        await new Promise((r) => http.get({ port: server.address().port, host: '127.0.0.1' }, (res) => {
          see('response')();
          res.resume().on('end', r);
        }));
        await later(60);
      });
      clearInterval(again);
      server.close();
      await later(20);
      for (const name of Object.keys(seen).sort()) console.log(name, [...new Set(seen[name])].join());
    });
  `,
};

export default c;
