import type { ParityCase } from '../../src/types.ts';

// Who a server of the project sees, and whom its client: a request by IPv6 is `::1` at both ends, one by
// IPv4 `127.0.0.1`. IPv4 to a server that listens without a host (Node `::ffff:127.0.0.1`): compat `http.md`.
// A name without `family` is looked up by the machine: not here.
const child = `
  const http = require('node:http');
  http.get({ host: 'localhost', port: Number(process.env.PORT), family: 6, agent: false }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => process.stdout.write(body + ' | client ' + res.socket.remoteAddress + ' ' + res.socket.remoteFamily));
  }).on('error', (e) => process.stdout.write('error ' + e.code));
`;

export default {
  kind: 'http',
  nodeFetch: true,
  patchesSharedRealm: true,
  cwd: '/work',
  drainCapMs: 20_000,
  setup: { files: { 'work/child.cjs': child } },
  code: `
    const http = require('node:http');
    const process = require('node:process');
    const net = require('node:net');
    const { spawn } = require('node:child_process');
    const seen = (s) => [s.remoteAddress, s.remoteFamily, s.localAddress].join(' ');
    const serve = (req, res) => res.end('server ' + seen(req.socket));
    const listen = (...at) => new Promise((ok) => { const s = http.createServer(serve).listen(...at, () => ok(s)); });
    const get = (port, options) => new Promise((ok) => {
      const req = http.get({ port, ...options }, (res) => {
        let body = '';
        const client = [res.socket.remoteAddress, res.socket.remoteFamily].join(' ');
        res.on('data', (d) => (body += d));
        res.on('end', () => ok(body + ' | client ' + client));
      });
      req.on('error', (e) => ok('error ' + e.code));
    });
    const fetched = (url) => fetch(url).then((r) => r.text(), (e) => 'error ' + (e.cause?.code ?? e.name));
    (async () => {
      const dual = await listen(0);
      const six = await listen(0, '::1');
      const four = await listen(0, '127.0.0.1');
      for (const [name, server] of [['dual-stack', dual], ['::1', six]]) {
        const { port } = server.address();
        console.log(name, 'family 6', await get(port, { host: 'localhost', family: 6, agent: false }));
        console.log(name, "family 'IPv6'", await get(port, { host: 'localhost', family: 'IPv6', agent: false }));
        const agent = new http.Agent({ family: 6, keepAlive: true });
        console.log(name, "the agent's family 6", await get(port, { host: 'localhost', agent }), await get(port, { host: 'localhost', agent }));
        agent.destroy();
        console.log(name, '::1', await get(port, { host: '::1', agent: false }));
        console.log(name, '::1 by the global agent', await get(port, { host: '::1' }));
        console.log(name, 'fetch [::1]', await fetched('http://[::1]:' + port + '/'));
      }
      const { port } = four.address();
      console.log('127.0.0.1', 'family 4', await get(port, { host: 'localhost', family: 4, agent: false }));
      console.log('127.0.0.1', '127.0.0.1', await get(port, { host: '127.0.0.1', agent: false }));
      // IPv4 on the wire, however the client spells it.
      console.log('127.0.0.1', '::ffff:127.0.0.1', await get(port, { host: '::ffff:127.0.0.1', agent: false }));
      const agent = new http.Agent({ family: 4 });
      console.log('127.0.0.1', "the agent's family 4", await get(port, { host: 'localhost', agent }));
      console.log('127.0.0.1', 'fetch 127.0.0.1', await fetched('http://127.0.0.1:' + port + '/'));
      // The program's own connection, and its own bytes over one.
      const own = { port: dual.address().port, host: 'localhost', family: 6 };
      console.log('dual-stack', 'a connection by family 6, for another host', await get(own.port, { host: 'my.test', createConnection: () => net.connect(own) }));
      console.log('dual-stack', 'bytes by family 6', await new Promise((ok) => {
        let text = '';
        const c = net.connect(own, () => c.write('GET / HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n'));
        c.on('data', (d) => (text += d)).on('end', () => ok(/server [^\\r]*/.exec(text)[0])).on('error', (e) => ok('error ' + e.code));
      }));
      const env = { PORT: String(dual.address().port) };
      const proc = spawn(process.execPath, [process.cwd() + '/child.cjs'], { cwd: process.cwd(), env });
      let out = '';
      proc.stdout.on('data', (d) => (out += d));
      await new Promise((ok) => proc.on('close', ok));
      console.log('dual-stack', 'from a child process, family 6', out);
      for (const server of [dual, six, four]) server.close();
      http.globalAgent.destroy();
    })();
  `,
} satisfies ParityCase;
