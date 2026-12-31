/**
 * The client destroys the response on its head; the server's one write was past the mark (C12). Node's
 * kernel took the 4 KiB (under any OS's send buffer): `'drain'`, the callback, an `end()` in either is
 * `'finish'`, then `'close'`. 32 MiB are past any kernel's: neither `'drain'` nor `'finish'`; the callback's
 * error (Node: ECANCELED) is not modelled, so not printed.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const { once } = require('node:events');
    async function scene(name, size, endIn) {
      const log = [];
      let closed;
      const serverClosed = new Promise((r) => (closed = r));
      const server = http.createServer({ highWaterMark: 1024 }, (req, res) => {
        res.on('drain', () => { log.push('drain'); if (endIn === 'drain') res.end(); });
        if (endIn === 'await') once(res, 'drain').then(() => res.end());
        res.on('finish', () => log.push('finish'));
        res.on('close', () => { log.push('close'); closed(); });
        res.on('error', (e) => log.push('error:' + e.code));
        const ok = res.write(Buffer.alloc(size, 97), (err) => {
          log.push('write-cb:' + (err ? err.code : 'ok'));
          if (endIn === 'cb') res.end();
        });
        log.push('write=' + ok);
        if (endIn === 'now') res.end();
      });
      await new Promise((r) => server.listen(0, r));
      const { port } = server.address();
      await new Promise((resolve) => {
        const req = http.get({ port, agent: false }, (res) => {
          res.destroy();
          res.on('close', resolve);
        });
        req.on('error', resolve);
      });
      await serverClosed;
      console.log(name + ': ' + log.filter((x) => size < 1e6 || !x.startsWith('write-cb')).join(' '));
      server.close();
    }
    (async () => {
      await scene('past the mark, end() in drain', 4096, 'drain');
      await scene('past the mark, end() in the callback', 4096, 'cb');
      await scene('past the mark, end() after await once(drain)', 4096, 'await');
      await scene('past the kernel, end() in drain', 32 * 1024 * 1024, 'drain');
      await scene('under the mark, end() at once', 512, 'now');
    })();
  `,
};

export default c;
