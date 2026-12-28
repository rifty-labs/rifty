import type { ParityCase } from '../../src/types.ts';

/** A write's callback when the request is destroyed right after it, or in the callback of the write before. */
const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const programs = {
      'at connect': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a'); req.destroy(); })),
      'at connect, two': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a'); write('b'); req.destroy(); })),
      'at connect, end': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a'); req.end(() => console.log('ended')); req.destroy(); })),
      'a turn after connect': (req, write) => req.on('socket', (s) => s.on('connect', () => setImmediate(() => { write('a'); req.destroy(); }))),
      'waiting, destroyed in the first callback': (req, write) => { write('a', () => req.destroy()); write('b'); write('c'); },
      'destroyed in the first callback': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a', () => req.destroy()); write('b'); write('c'); })),
      'between two writes': (req, write) => { write('a', () => { write('b'); req.destroy(); }); },
      'at connect, destroyed on the next tick': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a'); process.nextTick(() => req.destroy()); })),
      'at connect, destroyed in a microtask': (req, write) => req.on('socket', (s) => s.on('connect', () => { write('a'); queueMicrotask(() => req.destroy()); })),
      'corked': (req, write) => { req.cork(); write('a', () => req.destroy()); write('b'); req.uncork(); },
    };
    const server = http.createServer((q, s) => q.resume().on('end', () => s.end()).on('error', () => {}));
    server.listen(0, async () => {
      for (const [name, program] of Object.entries(programs)) {
        console.log('-- ' + name);
        await new Promise((ok) => {
          const req = http.request({ port: server.address().port, method: 'POST', agent: false });
          req.on('error', (e) => console.log('error', e.code));
          req.on('close', () => { console.log('close'); setTimeout(ok, 20); });
          program(req, (text, then) => req.write(text, (e) => {
            console.log('written', text, e ? e.code : e);
            then?.();
          }));
        });
      }
      server.close();
      server.closeAllConnections();
    });
  `,
};

export default c;
