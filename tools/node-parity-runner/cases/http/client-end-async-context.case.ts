import type { ParityCase } from '../../src/types.ts';

// `'finish'` and the callback of `end()` run in the store of the call that ended the request, once its
// socket has connected; what is written before that goes out in the request's own.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage();
    const server = http.createServer((q, s) => { s.write('a'); q.resume().on('end', () => s.end('b')); });
    const events = {
      now: (req, run) => run(),
      socket: (req, run) => req.on('socket', run),
      connect: (req, run) => req.on('socket', (socket) => socket.on('connect', run)),
      response: (req, run) => req.on('response', run),
      data: (req, run) => req.on('response', (res) => res.once('data', run)),
      tick: (req, run) => req.on('response', () => process.nextTick(run)),
      microtask: (req, run) => req.on('response', () => queueMicrotask(run)),
      immediate: (req, run) => req.on('response', () => setImmediate(run)),
    };
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      const one = (write, end) => S.run('request', () => new Promise((resolve) => {
        const seen = [];
        const req = http.request({ host: '127.0.0.1', port, agent: false, method: 'POST' });
        req.on('finish', () => seen.push('finish ' + S.getStore()));
        req.on('response', (res) => res.on('data', () => {}));
        req.on('close', () => { console.log('write at ' + write + ', end at ' + end + ':', seen.join(', ')); resolve(); });
        events[write](req, () => S.run('writer', () => req.write('x', () => seen.push('written ' + S.getStore()))));
        events[end](req, () => S.run('ender', () => req.end(() => seen.push('end ' + S.getStore()))));
      }));
      for (const write of ['now', 'socket', 'connect'])
        for (const end of Object.keys(events).slice(Object.keys(events).indexOf(write)))
          // Written and ended in one turn of a connected socket: \`backlog/net/http-client-write-callback-of-a-corked-turn\`.
          if (write + end !== 'connectconnect') await one(write, end);
      server.close();
    });
  `,
} satisfies ParityCase;
