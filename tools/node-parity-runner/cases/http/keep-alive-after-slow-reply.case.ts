import type { ParityCase } from '../../src/types.ts';

// C05: a request sent inside keepAliveTimeout whose answer outlasts it; the next one on that socket is still served.
// Times: a process that stands still for 1 s between any two steps changes nothing, on Node either.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: String.raw`
    const http = require('node:http');
    const net = require('node:net');
    (async () => {
      const served = [];
      const server = http.createServer((req, res) => {
        served.push(req.url);
        if (req.url === '/slow') setTimeout(() => res.end('slow-done'), 2000);
        else res.end('fast-done');
      });
      server.keepAliveTimeout = 1500;
      server.keepAliveTimeoutBuffer = 0;
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const s = net.connect({ port: server.address().port, host: '127.0.0.1' });
      const log = [];
      let text = '';
      let step = 0;
      const get = (p) => s.write('GET ' + p + ' HTTP/1.1\r\nHost: own.test\r\n\r\n', (e) => log.push('w ' + p + (e ? ' ' + e.code : '')));
      s.on('data', (d) => {
        text += d.toString('latin1');
        if (step === 0 && text.includes('fast-done')) { step = 1; text = ''; log.push('reply1'); setTimeout(() => get('/slow'), 30); }
        else if (step === 1 && text.includes('slow-done')) { step = 2; text = ''; log.push('reply2'); get('/fast?3'); }
        else if (step === 2 && text.includes('fast-done')) { step = 3; log.push('reply3'); s.end(); }
      });
      s.on('end', () => log.push('end'));
      s.on('error', (e) => log.push('error ' + e.code));
      s.on('close', () => log.push('close'));
      await new Promise((r) => s.on('connect', r));
      get('/fast');
      await new Promise((r) => s.on('close', r));
      console.log(log.join(' | '));
      console.log('served: ' + served.join(' '));
      s.destroy(); server.close(); server.closeAllConnections();
    })();
  `,
};
export default c;
