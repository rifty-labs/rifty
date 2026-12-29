import type { ParityCase } from '../../src/types.ts';

// A test's fake clock stands over `performance.now` and `Date.now` too. Node's own modules read the
// machine's; `console.time` alone asks the program's `process.hrtime`.
export default {
  kind: 'http',
  // The guest's own `process`.
  stdin: [],
  patchesSharedRealm: true,
  drainCapMs: 5_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const os = require('node:os');
    const { Console } = require('node:console');
    const { Writable } = require('node:stream');
    const real = { performance: performance.now, Date: Date.now, hrtime: process.hrtime, setTimeout };
    const now = performance.now.bind(performance);
    const timed = () => {
      let out = '';
      const console = new Console(new Writable({ write(part, encoding, done) { out += part; done(); } }));
      console.time('t');
      const end = now() + 5;
      while (now() < end);
      console.timeEnd('t');
      return parseFloat(out.slice(3)) > 0 ? 'moves' : 'stands';
    };
    const restore = () => { performance.now = real.performance; Date.now = real.Date; process.hrtime = real.hrtime; };
    const server = http.createServer({ requestTimeout: 100, headersTimeout: 50, connectionsCheckingInterval: 20 }, () => {});
    server.listen(0, '127.0.0.1', async () => {
      const up = os.uptime();
      performance.now = () => 0;
      Date.now = () => 0;
      console.log('console.time', timed());
      process.hrtime = Object.assign(() => [0, 0], { bigint: () => 0n });
      console.log('console.time without hrtime', timed());
      console.log('os.uptime', os.uptime() >= up ? 'goes on' : 'stands');
      const text = await new Promise((done) => {
        const late = real.setTimeout(done, 1500, 'nothing came');
        let text = '';
        const socket = net.connect(server.address().port, '127.0.0.1', () => socket.write('POST / HTTP/1.1\\r\\nHost: a\\r\\nContent-Length: 9\\r\\n\\r\\nab'));
        socket.on('data', (part) => { text += part; }).on('close', () => { clearTimeout(late); done(text); });
      });
      console.log('requestTimeout', text.split('\\r\\n')[0]);
      restore();
      server.close();
      server.closeAllConnections();
    });
  `,
} satisfies ParityCase;
