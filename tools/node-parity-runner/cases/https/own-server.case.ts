import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

/** `https.createServer` and its clients in one program: requests, keep-alive, upgrades, refusals. Oracle: live Node. */
export default {
  kind: 'http',
  drainCapMs: 20_000,
  setup: {
    files: pemKeys(
      'agent1-key',
      'agent1-cert',
      'agent2-key',
      'agent2-cert',
      'agent3-key',
      'agent3-cert',
      'ca1-cert',
      'ca2-cert',
    ),
  },
  code: `
    const https = require('node:https');
    const http = require('node:http');
    const tls = require('node:tls');
    const net = require('node:net');
    const { once } = require('node:events');
    const read = (name) => require('node:fs').readFileSync(name + '.pem');
    const pair = (name) => ({ key: read(name + '-key'), cert: read(name + '-cert') });
    // The runner does not ask net what holds the process.
    const hold = setInterval(() => {}, 1000);
    const ask = (options, body) => new Promise((ok) => {
      const req = https.request(options, async (res) => {
        const { authorized, encrypted } = res.socket;
        const protocol = res.socket.getProtocol();
        let text = '';
        for await (const part of res.setEncoding('latin1')) text += part;
        ok([res.statusCode, res.headers.connection, text.length > 200 ? text.length : text, req.reusedSocket, authorized, encrypted, protocol].join(' '));
      });
      req.on('error', (e) => ok(e.code + ' ' + e.message.trim().replace(/^[0-9A-F]+:/, '')));
      req.end(body);
    });
    (async () => {
      const server = https.createServer({ ...pair('agent1'), ca: read('ca2-cert'), requestCert: true, rejectUnauthorized: false }, async (req, res) => {
        let body = '';
        for await (const part of req) body += part;
        const { CN } = req.socket.getPeerCertificate().subject ?? {};
        if (req.url === '/big') return res.end(Buffer.alloc(300_000, 'x'));
        if (req.url === '/parts') { res.write('one '); setTimeout(() => res.end('two'), 5); return; }
        res.setHeader('x-b', [1, 2]);
        res.end([req.method, req.url, req.socket.encrypted, req.socket.authorized, CN, req.socket.servername, req.httpVersion, body.length].join());
      });
      console.log(server instanceof https.Server, server instanceof tls.Server, server instanceof net.Server, server instanceof http.Server, server.timeout, server.keepAliveTimeout, server.requestTimeout);
      server.on('clientError', (e, s) => { console.log('clientError', e.code); s.destroy(); });
      await new Promise((ok) => server.listen(0, ok));
      const { port } = server.address();
      const ca = read('ca1-cert');
      const agent = new https.Agent({ keepAlive: true, maxSockets: 1, ca, servername: 'agent1' });
      console.log(await ask({ port, path: '/a', agent }));
      console.log(await ask({ port, path: '/b', method: 'POST', agent }, 'x'.repeat(100_000)));
      console.log(await ask({ port, path: '/big', agent }), await ask({ port, path: '/parts', agent }));
      agent.destroy();
      console.log(await ask({ port, path: '/c', agent: false, ca, servername: 'agent1', ...pair('agent3') }));
      console.log(await ask({ port, path: '/d', rejectUnauthorized: false }));
      console.log(await ask('https://localhost:' + port + '/e'));
      console.log(await ask({ port, ca }));
      const plain = http.get({ port, createConnection: () => net.connect(port) }).on('error', (e) => console.log('http', e.code));
      await new Promise((ok) => plain.on('close', ok));

      server.on('upgrade', (req, socket, head) => { socket.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: echo\\r\\n\\r\\n'); socket.pipe(socket); });
      const up = https.request({ port, ca, servername: 'agent1', headers: { Connection: 'Upgrade', Upgrade: 'echo' } }).end();
      const [res, socket] = await once(up, 'upgrade');
      socket.write('ping');
      console.log(res.statusCode, String((await once(socket, 'data'))[0]), socket.encrypted);
      socket.end();
      await once(socket, 'close');

      server.setSecureContext(pair('agent2'));
      console.log(await ask({ port, agent: false, ca, servername: 'agent2' }));
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      // Vite's: HTTP/1.1 alone of what its list says, which Node does not read either.
      const both = require('node:http2').createSecureServer({ ...pair('agent1'), allowHTTP1: true, ALPNProtocols: ['x', 'http/1.1'] }, (req, res) => res.end(req.httpVersion));
      await new Promise((ok) => both.listen(0, ok));
      const to = { port: both.address().port, ca, servername: 'agent1' };
      for (const ALPNProtocols of [['http/1.1'], ['x'], undefined])
        await new Promise((ok) => {
          const c = tls.connect({ ...to, ALPNProtocols }).on('secureConnect', () => { console.log('http2', c.alpnProtocol); c.destroy(); });
          c.on('error', (e) => console.log('http2', e.code)).on('close', ok);
        });
      console.log(await ask({ ...to, agent: false }));
      both.closeAllConnections?.();
      both.close();
      for (const bad of [5, 'x']) { try { https.createServer(bad); } catch (e) { console.log(e.name, e.code, e.message); } }
      clearInterval(hold);
    })();
  `,
} satisfies ParityCase;
