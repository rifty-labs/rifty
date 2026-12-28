import type { ParityCase } from '../../src/types.ts';

/** `bytesWritten`, step by step, of what went out, what met no server, and what a program's own `_writeGeneric` took. */
const c: ParityCase = {
  kind: 'http',
  expected: /mock 4/,
  code: `
    const net = require('node:net');
    const own = net.Socket.prototype.connect;
    const closed = (socket) => new Promise((done) => socket.on('error', () => {}).on('close', done));
    const writes = {
      two: (socket, told) => { socket.write('abc', told); socket.write('\u00e4', told); },
      corked: (socket, told) => { socket.cork(); socket.write('abc', told); socket.write('\u00e4', told); told(); socket.uncork(); },
      'an empty one first': (socket, told) => { socket.write('', told); socket.write('\u00e4', told); },
      destroyed: (socket, told) => { socket.write('abc', told); socket.write('d', told); told(); socket.destroy(); },
    };
    /** The count at each step. */
    const steps = async (title, port, name, open) => {
      const seen = [];
      const socket = net.connect(port, '127.0.0.1');
      const count = (step) => seen.push(step + ' ' + socket.bytesWritten);
      let left = 2;
      socket.on('connect', () => count('connect')).on('error', () => count('error'));
      const done = closed(socket);
      writes[name](socket, (error) => {
        count('told');
        if (error !== undefined && open && --left === 0) socket.destroy();
      });
      count('written');
      await done;
      count('closed');
      console.log(title + ', ' + name + ':', seen.join(', '));
    };
    const run = async (title) => {
      const never = new net.Socket();
      never.write('abc', () => {});
      await closed(never);
      console.log(title, 'never connected', never.bytesWritten);
      const server = net.createServer((peer) => peer.on('error', () => {}).resume());
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address();
      const socket = net.connect(port, '127.0.0.1');
      socket.write('early');
      await new Promise((done) => socket.write('x', done));
      console.log(title, 'written', socket.bytesWritten);
      socket.destroy();
      for (const row of Object.keys(writes)) await steps(title + ' reaches', port, row, true);
      await new Promise((done) => server.close(done));
      for (const row of Object.keys(writes)) await steps(title + ' refused', port, row, false);
      const refused = net.connect(port, '127.0.0.1');
      refused.write('lost');
      refused.write('a longer one');
      await closed(refused);
      console.log(title, 'refused', refused.bytesWritten);
    };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      await run('own');
      net.Socket.prototype.connect = function (...args) { return own.apply(this, args); };
      await run('traced');
      net.Socket.prototype.connect = function (...args) {
        own.apply(this, args);
        const handle = this._handle;
        handle.connect = (req) => {
          this._writeGeneric = (writev, data, encoding, done) => done();
          handle.readStart = handle.readStop = () => 0;
          setImmediate(() => req.oncomplete(0, handle, req, true, true));
          return 0;
        };
        return this;
      };
      const mock = net.connect(1, '127.0.0.1');
      await new Promise((done) => mock.write('four', done));
      console.log('mock', mock.bytesWritten);
      mock.destroy();
      net.Socket.prototype.connect = function (...args) {
        own.apply(this, args);
        this._handle.connect = () => process.nextTick(() => this.destroy(new Error('no'))) ?? 0;
        return this;
      };
      const ended = net.connect(1, '127.0.0.1');
      ended.write('lost');
      ended.write('a longer one');
      await closed(ended);
      console.log('mock refuses', ended.bytesWritten);
      net.Socket.prototype.connect = own;
      clearInterval(hold);
    })();
  `,
};
export default c;
