import type { ParityCase } from '../../src/types.ts';

/**
 * A program's own `connect` on `net.Socket.prototype` and the socket's `_handle`: the addresses with and without its
 * `getpeername`/`getsockname`, before, while and after it is connected; the writes it takes, as the program
 * gave them.
 */
const c: ParityCase = {
  kind: 'http',
  expected: /writev late: closed/,
  code: `
    const net = require('node:net');
    const own = net.Socket.prototype.connect;
    const named = (address, port) => (into) => { Object.assign(into, { address, family: 'IPv4', port }); return 0; };
    const took = (title) => (writev, data, encoding, done) => {
      const parts = Array.isArray(data) ? data : [{ chunk: data, encoding }];
      console.log(title, writev, encoding, parts.map(({ chunk, encoding }) => [typeof chunk, encoding, String(Buffer.from(chunk, encoding))].join(' ')).join(' + '));
      done();
    };
    const answers = (socket, title) => {
      const handle = socket._handle;
      handle.connect = (req) => {
        handle.readStart = handle.readStop = () => 0;
        socket._writeGeneric = took(title);
        setImmediate(() => req.oncomplete(0, handle, req, true, true));
        return 0;
      };
    };
    const takes = {
      'a tracer': () => {},
      'named by its handle': ({ _handle }) => {
        _handle.getpeername = named('127.0.0.8', 8123);
        _handle.getsockname = named('127.0.0.7', 7123);
      },
      'one that fails': ({ _handle }) => {
        _handle.getpeername = () => -107;
        _handle.getsockname = () => { console.log('asked'); return -107; };
      },
      'writev early': (socket) => answers(socket, 'writev early'),
      'writev late': (socket) => answers(socket, 'writev late'),
    };
    const write = (socket) => new Promise((done) => {
      socket.cork();
      socket.write('ab\\u00e4');
      socket.write('6162', 'hex');
      socket.write(Buffer.from('defg'), done);
      socket.uncork();
    });
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      const server = net.createServer((peer) => peer.on('error', () => {}).resume());
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address();
      for (const [title, take] of Object.entries(takes)) {
        net.Socket.prototype.connect = function (...args) {
          own.apply(this, args);
          take(this);
          return this;
        };
        const socket = net.connect(port, '127.0.0.1');
        const show = (step) => {
          const { address, family, port: at } = socket.address();
          const remote = [socket.remoteAddress, socket.remoteFamily, socket.remotePort === port ? 'PORT' : socket.remotePort];
          const local = [socket.localAddress, socket.localFamily, typeof socket.localPort];
          console.log(title + ': ' + step, [remote, local, [address, family, at === socket.localPort]].join(' | '), socket.bytesWritten);
        };
        show('started');
        const closed = new Promise((done) => socket.on('close', done));
        const early = title === 'writev early' ? write(socket) : undefined;
        await new Promise((done) => socket.on('connect', done));
        show('connected');
        await (early ?? write(socket));
        await new Promise((done) => socket.write('one', 'latin1', done));
        show('written');
        socket.destroy();
        await closed;
        show('closed');
      }
      net.Socket.prototype.connect = own;
      server.close();
      clearInterval(hold);
    })();
  `,
};
export default c;
