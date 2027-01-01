import type { ParityCase } from '../../src/types.ts';

// A request over a program's own socket goes out when that socket's own `lookup` has answered, if it does.
export default {
  kind: 'http',
  // Its own timers hold the loop without a gap (`setInterval`, then the rows' `soon(400)`): 753–777 ms measured
  // (5 runs, `-replaced` too); twice that.
  drainCapMs: 2_000,
  code: `
    const net = require('node:net');
    const http = require('node:http');
    const running = setInterval(() => {}, 1000);
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    let out;
    const server = http.createServer((req, res) => { out.push('server'); req.resume().on('end', () => res.end('hi')); });
    const row = async (name, answer, act = () => {}, agent) => {
      out = [];
      const { port } = server.address();
      const lookup = (host, options, cb) => { out.push('asked'); setTimeout(() => { out.push('answers'); answer(cb); }, 40); };
      const createConnection = () => net.connect({ host: 'localhost', port, lookup });
      if (agent) agent.createConnection = createConnection;
      const req = http.request({ host: 'localhost', port, ...(agent ? { agent } : { createConnection }), method: 'POST' });
      const over = new Promise((ok) => req.on('close', ok));
      req.on('response', (res) => { out.push('response'); res.resume(); }).on('error', (e) => out.push(e.code || e.message)).on('close', () => out.push('close'));
      req.write('body', (e) => out.push('written ' + (e ? e.code : 'ok')));
      req.end();
      act(req);
      await Promise.race([over, soon(400)]);
      await soon(20);
      console.log(name, out.join());
    };
    server.listen(0, '127.0.0.1', async () => {
      const local = [{ address: '127.0.0.1', family: 4 }];
      await row('answered', (cb) => cb(null, local));
      await row('refused', (cb) => cb(Object.assign(new Error('mine'), { code: 'MINE' })));
      await row('silent', () => {}, (req) => setTimeout(() => req.destroy(), 100));
      await row('destroyed before', (cb) => cb(null, local), (req) => req.destroy());
      const agent = new http.Agent({ keepAlive: true });
      await row('of an agent', (cb) => cb(null, local), undefined, agent);
      agent.destroy();
      await row('refused to an agent', (cb) => cb(Object.assign(new Error('mine'), { code: 'MINE' })), undefined, agent);
      agent.destroy();
      clearInterval(running);
      server.closeAllConnections();
      server.close();
    });
  `,
} satisfies ParityCase;
