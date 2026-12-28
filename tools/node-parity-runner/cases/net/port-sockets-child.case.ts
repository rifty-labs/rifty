import type { ParityCase } from '../../src/types.ts';

// Bytes at a port between two processes: either one serves, and what each hears of the other's end.
// One that exits or is killed: `tests/registry-locks/bu-raw-tcp/`. Node 24.16 tells nobody of a
// terminated thread's locks.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  drainCapMs: 30_000,
  setup: {
    files: {
      'project/server.cjs': `
        const net = require('node:net');
        const how = {
          greet: (s) => { s.write('hello'); s.on('data', (d) => s.write('<' + d + '>')).on('end', () => server.close()); },
          reset: (s) => s.on('data', () => { s.resetAndDestroy(); server.close(); }),
          sink: (s) => { let n = 0; s.on('data', (d) => (n += d.length)).on('end', () => { s.end(String(n)); server.close(); }); },
        }[process.argv[2]];
        const running = setInterval(() => {}, 1000); // The runner drains timers, not open sockets.
        const server = net.createServer(how).on('close', () => clearInterval(running)).listen(0, '127.0.0.1', () => {
          process.stdout.write(String(server.address().port) + ';');
          if (process.argv[3] === 'busy') setTimeout(() => { const until = Date.now() + 300; while (Date.now() < until); }, 0);
        });
      `,
      'project/client.cjs': `
        const net = require('node:net');
        const running = setInterval(() => {}, 1000);
        const c = net.connect(+process.argv[2], '127.0.0.1').on('close', () => clearInterval(running));
        c.on('data', (d) => { process.stdout.write('got ' + d); c.end(); });
      `,
    },
  },
  code: `
    const net = require('node:net');
    const { spawn } = require('node:child_process');
    const { once } = require('node:events');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const closing = (socket) => new Promise((ok) => socket.on('close', ok));
    const running = setInterval(() => {}, 1000);
    const heard = (socket) => {
      const list = [];
      let read = '';
      for (const event of ['connect', 'end', 'error', 'close']) socket.on(event, (e) => list.push(event + (event === 'close' ? ' ' + e : e ? ' ' + e.syscall + ' ' + e.code : '')));
      socket.on('data', (d) => { read += d; });
      socket.told = () => list.join(', ') + ' | ' + read;
      return socket;
    };
    const serverOf = async (...args) => {
      const child = spawn('node', ['server.cjs', ...args]);
      let out = '';
      while (!out.includes(';')) out += (await once(child.stdout, 'data'))[0];
      child.port = parseInt(out);
      return child;
    };
    const connect = (child) => heard(net.connect(child.port, '127.0.0.1'));
    (async () => {
      const [greet, reset, sink, busy] = await Promise.all([
        serverOf('greet'), serverOf('reset'), serverOf('sink'), serverOf('greet', 'busy'),
      ]);

      let c = connect(greet);
      await once(c, 'data');
      c.write('one');
      await once(c, 'data');
      const over = once(greet, 'exit');
      c.end();
      await closing(c);
      console.log('greeted:', c.told(), (await over)[0]);

      // A busy process: the connection is there, its bytes wait.
      await soon(20);
      c = connect(busy);
      const begun = Date.now();
      await once(c, 'connect');
      console.log('connected at once', Date.now() - begun < 150);
      c.write('two');
      while (!c.told().endsWith('<two>')) await soon(5);
      c.end();
      await closing(c);
      console.log('busy:', c.told());

      c = connect(reset);
      c.write('x');
      await closing(c);
      console.log('reset:', c.told());

      c = connect(sink);
      c.end(Buffer.alloc(2e7));
      await closing(c);
      console.log('sunk:', c.told());

      // This process serves.
      const peers = [];
      const server = net.createServer((s) => { heard(s); s.at = closing(s); peers.push(s); server.emit('peer', s); });
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      const { port } = server.address();
      const child = spawn('node', ['client.cjs', String(port)]);
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      const [s] = await once(server, 'peer');
      s.write('from the parent');
      await s.at;
      console.log('client:', s.told(), out);

      server.close(() => console.log('closed'));
      clearInterval(running);
    })();
  `,
} satisfies ParityCase;
