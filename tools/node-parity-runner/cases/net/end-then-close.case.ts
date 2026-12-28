import type { ParityCase } from '../../src/types.ts';
import { END_MOMENTS } from './end-moments.ts';

// What the other end hears of `end()` and a `destroy()` right behind it. A process that exits there:
// `processes.mjs` of `tests/fixtures/raw-tcp` and of the path sockets.
const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  drainCapMs: 30_000,
  code: `${END_MOMENTS}
    const net = require('node:net');
    const { once } = require('node:events');
    const running = setInterval(() => {}, 1000); // The runner drains timers, not open sockets.
    let paths = 0;
    const serve = async (kind, mine) => {
      const at = kind === 'port' ? { port: 0, host: '127.0.0.1' } : { path: 'end-' + ++paths + '.sock' };
      const server = net.createServer(mine).listen(at);
      await once(server, 'listening');
      if (kind === 'port') at.port = server.address().port;
      return { server, at };
    };
    (async () => {
      for (const kind of ['port', 'path']) for (const side of ['client', 'server']) for (const [end, moment, unread] of rows) {
        let go;
        const sent = new Promise((resolve) => (go = resolve));
        const ready = unread && ((run) => sent.then(run));
        const mine = (socket) => call(socket, end, moment, () => socket.destroy(), ready);
        const { server, at } = await serve(kind, side === 'server' ? mine : undefined);
        const client = net.connect(at);
        if (side === 'client') client.on('connect', () => mine(client));
        const other = side === 'server' ? client : (await once(server, 'connection'))[0];
        console.log(kind, side, end, unread + ', destroyed', moment + ':', await heard(other, unread && go));
        server.close();
      }
      clearInterval(running);
    })();
  `,
};

export default c;
