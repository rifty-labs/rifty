import type { ParityCase } from '../../src/types.ts';

// `family` names the address a name is looked up to; at a project's server it is one server either
// way. It listens at every address, so whichever ones the machine's `localhost` has, 4 is 127.0.0.1
// and 6 is ::1.
export default {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { once } = require('node:events');
    const failed = (e) => [e.name, e.code, e.syscall, e.address, e.message.replace(/:\\d+$/, ':port')].join(' ');
    const said = (s) => [s.remoteAddress, s.remoteFamily].join(' ');
    const ask = (call, options, agent) => new Promise((ok) => {
      try {
        const req = http[call]({ host: 'localhost', ...options, ...(agent && { agent }) }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => ok(res.statusCode + ' ' + body));
        });
        req.on('error', (e) => ok(failed(e)));
        req.end();
      } catch (e) {
        ok('throws ' + failed(e));
      }
    });
    (async () => {
      const server = http.createServer((req, res) => res.end(req.headers.host.replace(/\\d+$/, 'port')));
      const raw = net.createServer((s) => {
        if (s.remoteAddress === '::1') console.log('its server', said(s), s.localAddress);
        s.resume();
      });
      for (const s of [server, raw]) await new Promise((ok) => s.listen(0, ok));
      const { port } = server.address();
      for (const family of [4, 6, 'IPv4', 'IPv6']) {
        for (const call of ['request', 'get']) {
          console.log(call, family, await ask(call, { port, family }));
          console.log(call, family, 'no agent', await ask(call, { port, family, agent: false }));
          const agent = new http.Agent({ family });
          console.log(call, family, "the agent's", await ask(call, { port }, agent));
          agent.destroy();
          const kept = new http.Agent({ family, keepAlive: true });
          console.log(call, family, 'kept', await ask(call, { port }, kept), await ask(call, { port }, kept));
          kept.destroy();
        }
      }
      console.log('127.0.0.1', await ask('get', { host: '127.0.0.1', port, family: 6 }));
      console.log('::1', await ask('get', { host: '::1', port, family: 4 }));
      console.log('5', await ask('get', { port, family: 5, agent: false }));
      for (const to of [port, raw.address().port])
        for (const options of [{ family: 4 }, { family: 6 }, { family: 'IPv6' }, { host: '127.0.0.1', family: 6 }, { host: '::1', family: 4 }]) {
          const socket = net.connect({ host: 'localhost', port: to, ...options });
          await once(socket, 'connect');
          if (to !== port) await new Promise((ok) => setTimeout(ok, 50));
          console.log('net', JSON.stringify(options), said(socket), socket.localAddress, socket.localFamily);
          socket.destroy();
          await once(socket, 'close');
        }
      const gone = raw.address().port;
      await new Promise((ok) => raw.close(ok));
      for (const family of [4, 6]) {
        console.log('nobody', family, await ask('get', { port: gone, family }));
        console.log('nobody', family, "the agent's", await ask('get', { port: gone }, new http.Agent({ family })));
        const [e] = await once(net.connect({ host: 'localhost', port: gone, family }), 'error');
        console.log('nobody', family, 'net', failed(e));
      }
      await new Promise((ok) => server.close(ok));
    })();
  `,
} satisfies ParityCase;
