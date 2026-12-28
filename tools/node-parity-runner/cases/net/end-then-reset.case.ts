import type { ParityCase } from '../../src/types.ts';
import { END_MOMENTS } from './end-moments.ts';

// What the other end hears of `end()` and a `resetAndDestroy()` right behind it.
const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  drainCapMs: 30_000,
  setup: {
    files: {
      // Node keeps the handle of a reset it refused, and spins: a process of its own, killed.
      'project/reset.cjs': `
        const net = require('node:net');
        const [, , port, end, moment, unread] = process.argv;
        ${END_MOMENTS}
        setInterval(() => {}, 1000);
        const ready = unread && ((go) => process.stdin.once('data', go));
        const mine = (socket) => call(socket, end, moment, () => socket.resetAndDestroy(), ready);
        if (+port) net.connect(+port, '127.0.0.1', function () { mine(this); });
        else net.createServer(mine).listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port)); });
      `,
    },
  },
  code: `${END_MOMENTS}
    const net = require('node:net');
    const { spawn } = require('node:child_process');
    const { once } = require('node:events');
    const running = setInterval(() => {}, 1000); // The runner drains timers, not open sockets.
    (async () => {
      const server = net.createServer().listen(0, '127.0.0.1');
      await once(server, 'listening');
      for (const [end, moment, unread] of rows) {
        const child = spawn('node', ['reset.cjs', String(server.address().port), end, moment, unread]);
        console.log('client', end, unread + ', reset', moment + ':', await heard((await once(server, 'connection'))[0], unread && (() => child.stdin.write('go'))));
        child.kill('SIGKILL');
      }
      server.close();
      // In the listener of the connection.
      const child = spawn('node', ['reset.cjs', '0', 'end(bytes)', 'at once', '']);
      const [port] = await once(child.stdout, 'data');
      console.log('server, reset:', await heard(net.connect(+port, '127.0.0.1')));
      child.kill('SIGKILL');
      clearInterval(running);
    })();
  `,
};

export default c;
