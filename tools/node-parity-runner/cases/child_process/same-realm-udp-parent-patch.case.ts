import type { ParityCase } from '../../src/types.ts';

// What the parent does to its `node:dgram` is not the child's: neither before the child loads its
// own nor between two loads (B10: the child's module is made of Node's exports, not of the parent's).
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js': `
        const send = (dgram, done) => {
          const socket = dgram.createSocket('udp4');
          socket.send('x', 8125, '127.0.0.1', () => { console.log('sent', socket instanceof dgram.Socket); done(); });
        };
        const first = require('node:dgram');
        console.log(Object.keys(first).join());
        process.once('message', async () => {
          await Promise.resolve();
          const again = require('node:dgram');
          console.log('same', again === first);
          send(again, () => process.exit(0));
        });
        process.send('loaded');
      `,
    },
  },
  code: `
    const { fork } = require('node:child_process');
    const dgram = require('node:dgram');
    const { Socket } = dgram;
    const run = (name, before, between) => new Promise((done) => {
      before();
      const child = fork('./child.js', [], { silent: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('message', () => { between(); child.send('go'); });
      child.on('close', (code, signal) => {
        console.log(name, code, signal, JSON.stringify(out));
        dgram.Socket = Socket;
        delete dgram.extra;
        done();
      });
    });
    const none = () => {};
    (async () => {
      await run('Socket', () => { dgram.Socket = class { constructor() { throw new Error('of the parent'); } }; }, none);
      await run('getter', () => { Object.defineProperty(dgram, 'extra', { enumerable: true, configurable: true, get() { throw new Error('read'); } }); }, none);
      await run('between', none, () => { dgram.Socket = undefined; });
    })();
  `,
} satisfies ParityCase;
