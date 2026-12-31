import type { ParityCase } from '../../src/types.ts';

// The callbacks of a same-realm child's UDP socket are the child's after an await too, as the socket
// is (B10): two at once each end by `process.exit()` in one, neither drops the other's; what one
// throws ends that child. `new dgram.Socket()` alike; a prototype the parent patched is the parent's.
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js': `
        process.channel?.unref();
        const dgram = require('node:dgram');
        const how = process.argv[2];
        const end = () => { console.log('called'); if (how.startsWith('throw')) throw new Error('its own'); process.exit(3); };
        (async () => {
          await Promise.resolve();
          const socket = how === 'new' ? new dgram.Socket('udp4') : dgram.createSocket('udp4');
          if (how === 'connect' || how === 'throw connect') return socket.connect(8125, '127.0.0.1', end);
          if (how === 'connected' || how === 'close') {
            await new Promise((done) => socket.connect(8125, '127.0.0.1', done));
            await Promise.resolve();
            return how === 'close' ? socket.close(end) : socket.send('x', end);
          }
          socket.send('x', 8125, how === 'name' ? 'localhost' : '127.0.0.1', end);
        })();
      `,
    },
  },
  code: `
    const cp = require('node:child_process');
    require('node:dgram').Socket.prototype.send = () => { throw new Error('of the parent'); };
    const run = (via, how) => new Promise((done) => {
      const child = via === 'fork' ? cp.fork('./child.js', [how], { silent: true }) : cp.spawn('node', ['child.js', how]);
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { if (String(chunk).includes('Error: its own')) out += 'reported'; });
      child.on('close', (code, signal) => done([via, how, code, signal, out].join(' ')));
    });
    (async () => {
      for (const how of ['send', 'name', 'connect', 'connected', 'close', 'new', 'throw send', 'throw connect'])
        console.log(JSON.stringify(await Promise.all([run('spawn', how), run('fork', how)])));
      console.log(process.getActiveResourcesInfo().filter((name) => /UDP/.test(name)).length);
    })();
  `,
} satisfies ParityCase;
