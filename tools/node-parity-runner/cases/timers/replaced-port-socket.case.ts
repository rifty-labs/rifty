import type { ParityCase } from '../../src/types.ts';

// Bytes at a port of another process, and what a client hears of its end, ask no clock of the program's.
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  patchesSharedRealm: true,
  setup: {
    files: {
      'fake.cjs': `
        const fake = () => { throw new Error('the fake clock'); };
        module.exports = () => {
          for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask']) globalThis[name] = fake;
          Date.now = performance.now = fake;
        };
      `,
      'server.cjs': `
        const net = require('node:net');
        const stop = clearInterval;
        const running = setInterval(() => {}, 1000); // The runner drains timers, not open sockets.
        require('./fake.cjs')();
        const server = net.createServer((s) => {
          s.write('hello');
          s.on('data', (d) => s.write('<' + d + '>')).on('end', () => server.close());
        }).on('close', () => stop(running)).listen(0, '127.0.0.1', () => process.stdout.write(server.address().port + ';'));
      `,
      'client.cjs': `
        const net = require('node:net');
        const { once } = require('node:events');
        const stop = clearInterval;
        const running = setInterval(() => {}, 1000);
        require('./fake.cjs')();
        (async () => {
          const c = net.connect(+process.argv[2], '127.0.0.1');
          console.log(String((await once(c, 'data'))[0]));
          c.write('one');
          console.log(String((await once(c, 'data'))[0]));
          const closed = once(c, 'close');
          c.end();
          console.log('closed', ...(await closed));
        })().catch((error) => console.log(error.message)).finally(() => stop(running));
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const server = spawn(process.execPath, ['server.cjs']);
    server.stderr.pipe(process.stderr);
    const over = new Promise((resolve) => server.on('exit', resolve));
    server.stdout.once('data', (port) => {
      const client = spawn(process.execPath, ['client.cjs', String(parseInt(port))]);
      client.stdout.pipe(process.stdout);
      client.stderr.pipe(process.stderr);
      // Two processes end in no order.
      client.on('close', async () => console.log('server', await over));
    });
  `,
} satisfies ParityCase;
