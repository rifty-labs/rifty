/**
 * A server that answers before the upload has come: its `keepAliveTimeout` ends the connection the rest of the
 * upload still holds, and the agent's next request goes out. In one process and between two, over `node:http`'s own
 * connection and the program's (`net.connect`). One that has the whole body, not its end, hears `end()` out; a client
 * that never says it can end its process.
 */
import type { ParityCase } from '../../src/types.ts';

const server = `
    const http = require('node:http');
    let hits = 0;
    const options = { keepAliveTimeout: 100, keepAliveTimeoutBuffer: 0 };
    const early = http.createServer(options, (req, res) => {
      if (req.url === '/heard') req.on('data', () => {});
      ++hits;
      res.writeHead(req.url === '/next' ? 200 : 413).end(req.url === '/large' ? Buffer.alloc(1e6) : 'early');
    });
    const patient = http.createServer((req, res) => {
      const answer = () => res.end('patient');
      if (req.url === '/last') return void req.resume().on('end', answer);
      if (req.url !== '/failed') return void answer();
      const { pipeline, Writable } = require('node:stream');
      pipeline(req, new Writable({ write: (chunk, encoding, done) => done(new Error('full')) }), answer);
    });
    const servers = [early, patient];
    exports.ports = Promise.all(servers.map((it) => new Promise((resolve) => it.listen(0, '127.0.0.1', () => resolve(it.address().port)))));
    exports.close = () => servers.forEach((it) => it.close());
    if (process.send) exports.ports.then((ports) => process.send(ports));
`;

const program = `
    const http = require('node:http');
    const net = require('node:net');
    const host = '127.0.0.1';
    const refused = (port, agent, { path = '/', headers = {}, first, then, reads = 0 }) => new Promise((resolve) => {
      const seen = [];
      const over = (what) => { clearTimeout(late); resolve([...seen, what].join()); };
      // Node takes 100 ms.
      const late = setTimeout(() => over('the next one hangs'), 3000);
      const next = () => http.get({ host, port, agent, path: '/next' }, (res) => res.resume().on('end', () => over('next ' + res.statusCode)));
      const req = http.request({ host, port, agent, path, method: 'POST', headers }, (res) => {
        seen.push(res.statusCode);
        if (then) {
          if (then !== 'end') req.write(then);
          setTimeout(() => req.end(() => seen.push('told')), 105);
        }
        setTimeout(() => res.resume().on('end', () => { seen.push('end'); next(); }), reads);
      });
      for (const name of ['continue', 'finish', 'close']) req.on(name, () => seen.push(name));
      req.on('error', (error) => seen.push(error.code));
      if (first) req.write(first);
      else req.flushHeaders();
    });
    // The connection ended before the request did.
    const endedLate = (port, headers) => new Promise((resolve) => {
      const seen = [];
      const req = http.request({ host, port, agent: new http.Agent({ keepAlive: true }), method: 'POST', headers }, (res) => res.resume());
      for (const name of ['finish', 'close']) req.on(name, () => seen.push(name));
      req.on('error', (error) => seen.push(error.code));
      req.write('part');
      setTimeout(() => {
        req.end(() => seen.push('told'));
        setTimeout(() => resolve(seen.join()), 50);
      }, 300);
    });
    const ways = {
      agent: () => new http.Agent({ keepAlive: true, maxSockets: 1 }),
      'agent of net.connect': () => Object.assign(ways.agent(), { createConnection: (options) => net.connect(options) }),
    };
    const uploads = {
      'nothing sent': { headers: { 'Content-Length': 9 } },
      'a part sent': { headers: { 'Content-Length': 9 }, first: 'part' },
      'a chunk sent': { first: 'part' },
      'a part heard': { path: '/heard', first: 'part' },
      Expect: { headers: { Expect: '100-continue' } },
    };
    const ends = {
      'whole behind the answer': { headers: { 'Content-Length': 4 }, first: 'ab', then: 'cd' },
      'whole before the answer': { path: '/last', headers: { 'Content-Length': 4 }, first: 'abcd', then: 'end' },
      'whole with the answer': { headers: { 'Content-Length': 4 }, first: 'abcd', then: 'end' },
      'nothing to send': { headers: { 'Content-Length': 0 }, then: 'end' },
      'a failed pipeline': { path: '/failed', headers: { 'Content-Length': 4 }, first: 'ab', then: 'cd' },
      'chunks': { first: 'ab', then: 'cd' },
    };
    const all = async (where, [port, patient]) => {
      for (const [way, make] of Object.entries(ways)) {
        const rows = Object.entries(uploads).map(async ([what, how]) => [where, way, what, await refused(port, make(), how)]);
        // In one process its bytes come as one read: backlog net/http-objects-stream-lifecycle.
        if (where === 'other') rows.push(refused(port, make(), { path: '/large', first: 'part', reads: 400 }).then((seen) => [where, way, 'a large answer read late', seen]));
        for (const [what, how] of Object.entries(ends)) rows.push(refused(patient, make(), how).then((seen) => [where, way, what, seen]));
        for (const row of await Promise.all(rows)) console.log(...row);
      }
      const heads = { length: { 'Content-Length': 9 }, chunks: {}, 'length, close': { 'Content-Length': 9, Connection: 'close' } };
      const late = Object.entries(heads).map(async ([what, headers]) => [where, 'ended late,', what, await endedLate(port, headers)]);
      for (const row of await Promise.all(late)) console.log(...row);
    };
    (async () => {
      const own = require('./server.cjs');
      await all('own', await own.ports);
      own.close();
      await all('other', JSON.parse(process.argv[2]));
      process.exit();
    })();
`;

const leaves = `
    const http = require('node:http');
    const [early, patient] = JSON.parse(process.argv[2]);
    const agent = new http.Agent({ keepAlive: true });
    const send = (what, port, path, length, body) => {
      const req = http.request({ host: '127.0.0.1', port, path, agent, method: 'POST', headers: { 'Content-Length': length } }, (res) => res.resume().on('end', () => console.log(what)));
      if (body) req.write(body);
      else req.flushHeaders();
    };
    send('early', early, '/', 4, 'body');
    setTimeout(() => send('last', patient, '/last', 4, 'body'), 60);
    setTimeout(() => send('nothing', patient, '/last', 0), 120);
    setTimeout(() => { console.log('held'); process.exit(1); }, 7000).unref();
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  setup: { files: { 'server.cjs': server, 'program.cjs': program, 'leaves.cjs': leaves } },
  code: `
    const { fork } = require('node:child_process');
    const server = fork('server.cjs');
    server.once('message', (ports) => {
      const run = (file) => new Promise((resolve) => {
        const child = fork(file, [JSON.stringify(ports)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        let out = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (out += data));
        child.on('close', (code) => resolve(file + '\\n' + out + 'exit ' + code));
      });
      Promise.all(['program.cjs', 'leaves.cjs'].map(run)).then((outs) => {
        console.log(outs.join('\\n'));
        server.kill();
      });
    });
  `,
};
export default c;
