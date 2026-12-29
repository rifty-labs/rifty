import type { ParityCase } from '../../src/types.ts';

// How Node's console asks `process.hrtime`, a program's own too, and what neither it nor a socket's
// time-out nor an upgrade reads: the array iterator and `Date.now`.
export default {
  kind: 'http',
  // The guest's own `process`.
  stdin: [],
  patchesSharedRealm: true,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { Console } = require('node:console');
    const { hrtime } = process;
    const own = new Console(process.stdout);
    process.hrtime = (...args) => { console.log('asked with', JSON.stringify(args)); return args.length ? [1, 5e6] : [100, 7]; };
    own.time('t');
    own.timeLog('t');
    own.timeEnd('t');
    process.hrtime = hrtime;
    const earlier = hrtime();
    earlier[0]--;
    earlier[1] = 999_999_999;
    const [seconds, nanoseconds] = hrtime(earlier);
    console.log('no negative part', seconds >= 0, nanoseconds >= 0 && nanoseconds < 1e9);

    const iterator = Array.prototype[Symbol.iterator];
    const socket = new net.Socket();
    const failed = [];
    for (const run of [() => socket.setTimeout(10000), () => socket.setTimeout(0), () => own.time('u')]) {
      let error;
      Array.prototype[Symbol.iterator] = () => { throw new Error('iterator'); };
      try { run(); } catch (thrown) { error = thrown; } finally { Array.prototype[Symbol.iterator] = iterator; }
      failed.push(error?.message);
    }
    console.log('iterator', failed);
    socket.destroy();

    const server = http.createServer().on('upgrade', (request, socket) => socket.destroy()).listen(0, () => {
      const { now } = Date;
      let asked = 0;
      Date.now = () => { asked++; return 0; };
      const headers = { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': 13 };
      http.get({ port: server.address().port, headers }).on('error', (error) => {
        Date.now = now;
        console.log(error.code, 'Date.now asked', asked);
        server.close();
      });
    });
  `,
} satisfies ParityCase;
