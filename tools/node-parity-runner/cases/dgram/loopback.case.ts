import type { ParityCase } from '../../src/types.ts';

/** Datagrams to this machine with nobody there to have them: what a metrics or tracing client sees. */
const c: ParityCase = {
  stdin: [],
  timeoutMs: 20_000,
  code: `
    const dgram = require('node:dgram');
    const { promisify } = require('node:util');
    const { setTimeout: sleep } = require('node:timers/promises');
    const E = (e) => e && [e.name, e.code, e.errno, e.syscall, e.address, e.port, e.message, Object.keys(e)].join(' ');
    const back = (run) => new Promise((resolve) => run((...args) => resolve(args)));
    const nobody = 8125;
    const port = (name) => ({ ...name, port: name.port > 0 });
    const heard = (socket, label) => {
      for (const event of ['listening', 'connect', 'error', 'close'])
        socket.on(event, (e) => console.log(label, event, e ? E(e) : ''));
      return socket;
    };
    (async () => {
      const first = heard(dgram.createSocket('udp4'), 'first');
      try { first.address(); } catch (e) { console.log(E(e)); }
      const sent = back((done) => console.log(first.send('hello', nobody, '127.0.0.1', done)));
      try { first.address(); } catch (e) { console.log(E(e)); }
      console.log(await sent, port(first.address()), first.getSendQueueSize(), first.getSendQueueCount());
      const own = first.address().port;
      await back((done) => first.send([Buffer.from('a'), 'bc', new Uint8Array(2)], nobody, done)).then(console.log);
      await back((done) => first.send(Buffer.from('abcdef'), 1, 2, nobody, 'localhost', done)).then(console.log);
      await back((done) => first.send('', nobody, done)).then(console.log);
      console.log(first.address().port === own);
      await back((done) => console.log(first.close(done) === first));
      try { first.send('x', nobody); } catch (e) { console.log(E(e)); }

      for (const [type, ...hosts] of [['udp4', '0.0.0.0', '127.8.8.8', undefined, '::1', 'x'], ['udp6', '::1', '::', '::ffff:127.0.0.1', '::ffff:0.0.0.0', undefined, 'localhost', '127.0.0.1']]) {
        for (const host of hosts) {
          if (host === 'x') continue;
          const socket = dgram.createSocket(type);
          const [error, size] = await back((done) => socket.send('hello', nobody, host, done));
          console.log(type, host, E(error), size, port(socket.address()));
          const [refused] = await back((done) => socket.connect(nobody, host, done));
          if (refused) console.log(E(refused));
          else {
            console.log(port(socket.address()), socket.remoteAddress());
            socket.disconnect();
            console.log(socket.address());
          }
          const [again] = await back((done) => socket.send('hello', nobody, host, done));
          console.log(E(again), port(socket.address()));
          socket.close();
        }
      }
      for (const [type, host, size] of [['udp4', '127.0.0.1', 65507], ['udp4', '127.0.0.1', 65508], ['udp6', '::1', 65527], ['udp6', '::1', 65528], ['udp6', '::ffff:127.0.0.1', 65508]]) {
        const socket = dgram.createSocket(type);
        const [error, sent] = await back((done) => socket.send(Buffer.alloc(size), nobody, host, done));
        console.log(type, host, E(error), sent);
        socket.close();
      }

      const views = dgram.createSocket({ type: 'udp4', recvBufferSize: 4096, sendBufferSize: 1 });
      for (const data of [new Uint16Array(4), new DataView(new ArrayBuffer(12)), new Uint32Array(20000), [new Uint16Array(2), 'x']])
        await back((done) => views.send(data, nobody, done)).then(([error, size]) => console.log(E(error), size));
      console.log(views.getRecvBufferSize(), views.getSendBufferSize());
      views.setRecvBufferSize(5000);
      views.setSendBufferSize(5001);
      console.log(views.getRecvBufferSize(), views.getSendBufferSize());
      for (const size of [2 ** 31, 2 ** 32 - 1]) try { views.setRecvBufferSize(size); } catch (e) { console.log(String(e), e.name, e.code, e.errno, e.syscall, e.info, Object.keys(e)); }
      const unbound = dgram.createSocket('udp4');
      for (const method of ['getRecvBufferSize', 'getSendBufferSize', 'setRecvBufferSize', 'setSendBufferSize'])
        try { unbound[method](1000); } catch (e) { console.log(String(e)); }
      unbound.close();
      for (const parts of [1024, 1025])
        await back((done) => views.send(Array(parts).fill('x'), nobody, done)).then(([error, size]) => console.log(E(error), size));
      for (const wide of [false, true]) {
        if (wide) views.setBroadcast(true);
        await back((done) => views.send('x', nobody, '127.255.255.255', done)).then(([error, size]) => console.log(E(error), size));
        const one = dgram.createSocket('udp4');
        await back((done) => one.connect(nobody, '127.255.255.255', done)).then(([error]) => console.log(E(error)));
        one.close();
        if (!wide) continue;
        for (const [type, host] of [['udp4', '127.255.255.255'], ['udp6', '::ffff:127.255.255.255']]) {
          const all = heard(dgram.createSocket(type), 'all');
          await back((done) => all.send('x', nobody, done));
          all.setBroadcast(true);
          await back((done) => all.connect(nobody, host, done));
          await back((done) => all.send('x', done)).then(console.log);
          await sleep(20);
          all.close();
        }
      }
      heard(views, 'views');
      const { Promise: Own } = globalThis;
      globalThis.Promise = function () { throw new Error('the program\\'s'); };
      const disposed = views[Symbol.asyncDispose]();
      globalThis.Promise = Own;
      await disposed;
      console.log('disposed');
      const only = heard(dgram.createSocket({ type: 'udp4', ipv6Only: true }), 'only');
      only.send('x', nobody, () => console.log('never'));
      await sleep(50);
      only.close();

      // A peer that comes while a datagram waits; a \`bind\` too late.
      const early = heard(dgram.createSocket('udp4'), 'early');
      early.connect(nobody, '127.0.0.1');
      await back((done) => early.send('x', nobody, '127.0.0.1', done)).then(([error, size]) => console.log(E(error), size));
      early.close();
      const late = heard(dgram.createSocket('udp4'), 'late');
      const left = back((done) => late.send('x', nobody, '127.0.0.1', done));
      try { late.bind(0); } catch (e) { console.log(E(e)); }
      console.log(await left);
      late.close();

      // Nobody has it: the socket hears so with the next send, or by itself.
      const connected = heard(dgram.createSocket('udp4'), 'connected');
      console.log(await back((done) => connected.connect(nobody, '127.0.0.1', done)));
      const send = promisify(connected.send.bind(connected));
      for (let i = 0; i < 5; i++) await send('x').then((n) => console.log('sent', n), (e) => console.log(E(e)));
      await sleep(50);
      connected.send('x');
      connected.disconnect();
      await sleep(50);
      await back((done) => connected.connect(nobody, done));
      connected.send('x');
      await back((done) => connected.close(done));
      await sleep(50);

      const closed = heard(dgram.createSocket('udp4'), 'closed');
      closed.send('x', nobody, () => console.log('never'));
      await back((done) => closed.close(done));

      const controller = new AbortController();
      const aborted = heard(dgram.createSocket({ type: 'udp4', signal: controller.signal }), 'aborted');
      controller.abort();
      await sleep(1);
    })();
  `,
};

export default c;
