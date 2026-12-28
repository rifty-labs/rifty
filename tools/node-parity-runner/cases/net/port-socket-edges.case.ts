import type { ParityCase } from '../../src/types.ts';

// A connection's bytes at a port, off the straight path: who closed how, with what unread, and what
// each side hears of it. A side's events are in order; the two sides' are not compared.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 20_000,
  code: `
    const net = require('node:net');
    const { once } = require('node:events');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    // The runner drains timers, not open sockets.
    const running = setInterval(() => {}, 1000);
    const told = (name, socket, out) => {
      for (const event of ['end', 'finish', 'error', 'close'])
        socket.on(event, (v) => out.push(name + '.' + event + (event === 'close' ? ' ' + v : v ? ' ' + v.syscall + ' ' + v.code + ' ' + v.errno : '')));
      return socket;
    };
    const row = async (name, onSocket, client, options = {}) => {
      const out = [];
      const server = net.createServer(options.server || {}, (s) => onSocket(told('s', s, out), out));
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      const c = told('c', net.connect({ port: server.address().port, host: '127.0.0.1', ...options.client }), out);
      const over = new Promise((ok) => c.on('close', ok));
      await client(c, out);
      await over;
      while (!out.some((line) => line.startsWith('s.close'))) await soon(5);
      await new Promise((ok) => server.close(ok));
      const by = (side) => out.filter((line) => line.startsWith(side)).join(', ');
      console.log([name, by('c'), by('s')].join('\\n  '));
    };
    /** The peer has closed, and this side's loop has been round: two timers may fire in one turn. */
    const left = async (out) => { while (!out.some((line) => line.startsWith('s.close'))) await soon(5); await soon(20); };
    const cb = (out, name) => (e) => out.push('c.' + name + ' ' + (e ? e.syscall + ' ' + e.code : 'ok'));
    const data = (side, socket, out) => socket.on('data', (d) => out.push(side + '.data ' + d));
    (async () => {
      await row('the peer is gone, a half-open client writes twice', (s) => s.destroy(), async (c, out) => {
        c.resume();
        await once(c, 'end');
        await soon(20);
        c.write('x', cb(out, 'first'));
        await soon(20);
        c.write('y', cb(out, 'second'));
      }, { client: { allowHalfOpen: true } });
      await row('the peer resets', (s) => setTimeout(() => s.resetAndDestroy(), 20), async (c) => c.resume());
      await row('the peer resets, a paused client writes', (s) => { s.resume(); setTimeout(() => s.resetAndDestroy(), 20); }, async (c, out) => {
        c.pause();
        await left(out);
        c.write('x', cb(out, 'write'));
      });
      await row('the peer leaves a blocked write unread', (s) => { s.pause(); setTimeout(() => s.destroy(), 100); }, async (c, out) => {
        c.resume();
        c.write(Buffer.alloc(3e7), cb(out, 'write'));
      });
      await row('the same, the client paused', (s) => { s.pause(); setTimeout(() => s.destroy(), 100); }, async (c, out) => {
        c.pause();
        c.write(Buffer.alloc(3e7), cb(out, 'write'));
      });
      await row('a blocked write, destroyed', (s) => { s.pause(); setTimeout(() => s.destroy(), 100); }, async (c, out) => {
        c.write(Buffer.alloc(3e7), cb(out, 'write'));
        await soon(50);
        c.destroy();
      });
      await row('what the kernel takes at once', (s) => s.resume(), async (c, out) => {
        await once(c, 'connect');
        for (const size of [1, 65536, 1 << 20]) out.push('c.took ' + c.write(Buffer.alloc(size), cb(out, size)) + c.writableNeedDrain);
        c.end();
      });
      await row('held back and destroyed', (s, out) => s.on('data', () => out.push('s.data')), async (c, out) => {
        await once(c, 'connect');
        c.cork();
        c.write('a', cb(out, 'a'));
        c.write('b', cb(out, 'b'));
        c.destroy();
      });
      await row('a blocked write and one behind it, destroyed', (s) => { s.pause(); setTimeout(() => s.destroy(), 100); }, async (c, out) => {
        c.write(Buffer.alloc(3e7), cb(out, 'write'));
        c.write('behind', cb(out, 'behind'));
        await soon(50);
        c.destroy();
      });
      const endAndReset = (s) => { s.end('hello'); setTimeout(() => s.resetAndDestroy(), 20); };
      const halfOpen = { server: { allowHalfOpen: true }, client: { allowHalfOpen: true } };
      await row('the peer ends, then resets: a write', endAndReset, async (c, out) => {
        data('c', c, out);
        await left(out);
        c.write('x', cb(out, 'write'));
      }, halfOpen);
      await row('the same, the client paused', endAndReset, async (c, out) => {
        await once(c, 'connect');
        c.pause();
        await left(out);
        c.write('x', cb(out, 'write'));
      }, halfOpen);
      await row('the same, then it reads', endAndReset, async (c, out) => {
        await once(c, 'connect');
        c.pause();
        await left(out);
        data('c', c, out).resume();
        await once(c, 'end');
        c.destroy();
      }, halfOpen);
      await row('both destroy', (s) => s.on('data', () => s.destroy()), async (c) => { c.write('x'); await once(c, 'connect'); await soon(10); c.destroy(); });
      await row('both end', (s, out) => { data('s', s, out); setTimeout(() => s.end('s'), 20); }, async (c, out) => { data('c', c, out); c.end('c'); });
      await row('reset', (s) => s.resume(), async (c) => { await once(c, 'connect'); await soon(10); c.resetAndDestroy(); });
      await row('reset while connecting', (s) => s.resume(), async (c) => c.resetAndDestroy());
      await row('written and destroyed at the connection', (s, out) => { let all = ''; s.on('data', (d) => (all += d)).on('end', () => out.push('s.read ' + all)); }, async (c) => {
        await once(c, 'connect');
        c.write('a');
        c.write('b');
        c.destroy();
      });
      await row('the server ends, the client never reads', (s) => setTimeout(() => s.end(), 20), async () => {});
      await row('half open: an answer to the end', (s, out) => { data('s', s, out); s.on('end', () => s.end('bye')); }, async (c, out) => { data('c', c, out); c.end('hi'); }, { server: { allowHalfOpen: true } });
      await row('the server fails its socket', (s) => s.destroy(new Error('mine')), async (c) => c.resume());
      const asks = (how) => async (c, out) => { data('c', c, out); await once(c, 'connect'); c[how]('request', cb(out, how)); };
      await row('dropped at once, the client writes', (s) => s.destroy(), asks('write'));
      await row('the same, it ends', (s) => s.destroy(), asks('end'));
      await row('told and dropped', (s) => { s.write('no'); s.destroy(); }, asks('write'));
      await row('over the limit', () => {}, async (c, out) => {
        const full = net.createServer(() => {});
        full.maxConnections = 0;
        await new Promise((ok) => full.listen(0, '127.0.0.1', ok));
        const d = told('c.d', net.connect(full.address().port, '127.0.0.1'), out).resume();
        await once(d, 'connect');
        d.write('request', cb(out, 'd'));
        await once(d, 'close');
        full.close();
        c.destroy();
      });
      for (const order of [['write', 'destroy'], ['destroy', 'write']]) {
        let peer;
        await row('in one turn: ' + order, (s) => (peer = s.pause()), async (c, out) => {
          c.resume();
          await soon(30);
          for (const what of order) what === 'write' ? c.write('x', cb(out, 'write')) : peer.destroy();
        });
      }
      // Of a socket that does not read: it has enough unread, or the peer has ended. A write that went
      // out whole says ok here: net/path-socket-differences.
      for (const deaf of [true, false])
        for (const [name, how, size] of [['reset', 'resetAndDestroy', 1], ['reset, a big one', 'resetAndDestroy', 3e7], ['closed with bytes unread', 'destroy', 1]]) {
          let peer;
          await row('in one turn: ' + name + ', a write ' + deaf, (s) => (peer = s.pause()), async (c, out) => {
            await once(c, 'connect');
            c.write(Buffer.alloc(300_000));
            if (deaf) { c.pause(); peer.write(Buffer.alloc(300_000)); } else { c.resume(); peer.end(); await once(c, 'end'); }
            await soon(30);
            peer[how]();
            c.write(Buffer.alloc(size), size > 1 ? cb(out, 'write') : () => {});
          }, halfOpen);
        }
      for (const greeting of ['', 'hello'])
        await row('reset by the listener ' + greeting, (s) => { if (greeting) s.write(greeting); s.resetAndDestroy(); }, async (c, out) => {
          for (const event of ['connect', 'ready']) c.on(event, () => out.push('c.' + event));
          data('c', c, out);
          c.write('x', (e) => out.push('c.write ' + e.code));
        });

      // An address is connected to at the next tick, a name once it is looked up: to who listens then.
      for (const host of ['127.0.0.1', 'localhost'])
        for (const [name, change] of Object.entries({
          'destroyed at once': ({ c }) => void c.destroy(),
          'destroyed at the next tick': ({ c }) => process.nextTick(() => c.destroy()),
          'closed at once': ({ first }) => void first.close(),
          'closed at the next tick': ({ first }) => process.nextTick(() => first.close()),
          'another server at the next tick': ({ first, listen }) => process.nextTick(() => { first.close(); listen('second'); }),
        })) {
          if (name === 'closed at the next tick' && host === 'localhost') continue; // Node's lookup is a race.
          const out = [];
          const at = (hello) => net.createServer((s) => { out.push('s.' + hello); told('s', s, out).resume().end(hello); });
          const first = at('first');
          await new Promise((ok) => first.listen(0, '127.0.0.1', ok));
          const { port } = first.address();
          const c = told('c', net.connect({ port, host, family: 4 }), out); // Some machines name \`::1\` localhost too.
          c.on('error', (e) => out.push('c.' + e.message.replace(port, 'port')));
          c.on('connect', () => out.push('c.connect'));
          data('c', c, out);
          let second;
          change({ c, first, listen: (hello) => (second = at(hello)).listen(port, '127.0.0.1') });
          await once(c, 'close').catch(() => {});
          await soon(60);
          console.log(host, name, out.filter((l) => l[0] === 'c').join(', '), '|', out.filter((l) => l[0] === 's').join(', '));
          first.close();
          second?.close();
        }

      // The reader takes what was sent long ago: no activity of the writer's.
      await row('an idle time after the write', (s) => { s.pause(); setTimeout(() => s.resume(), 150); }, async (c, out) => {
        c.setTimeout(300, () => out.push('c.timeout'));
        c.write(Buffer.alloc(500_000), cb(out, 'write'));
        setTimeout(() => out.push('c.400 ms'), 400);
        await soon(500);
        c.destroy();
      });

      // The server closes in the client's connect listener: that connection is made.
      const single = net.createServer((s) => s.on('data', (d) => console.log('single', String(d))));
      await new Promise((ok) => single.listen(0, '127.0.0.1', ok));
      const late = net.connect(single.address().port, '127.0.0.1', () => {
        single.close(() => console.log('single closed'));
        late.write('one');
        late.end();
      });
      await once(late.resume(), 'close');
      while (single._connections) await soon(5);

      const fresh = new net.Socket();
      console.log(fresh.bufferSize, fresh.address(), fresh.remoteAddress, fresh.pending, fresh.readyState, fresh.connecting);
      fresh.on('error', (e) => console.log('not connected', e.code)).resetAndDestroy();

      // An idle time does not outlive a socket that never connected.
      const idle = new net.Socket();
      for (const event of ['timeout', 'close']) idle.on(event, () => console.log('idle', event));
      idle.setTimeout(10);
      idle.destroy();
      const never = () => console.log('never');
      console.log(idle.setTimeout(20, never) === idle, idle.timeout, idle.listenerCount('timeout'));
      const gone = net.connect(9, '127.0.0.1');
      gone.setTimeout(10, never);
      gone.destroy();
      gone.setTimeout('no number');
      console.log(gone.timeout, gone.listenerCount('timeout'));
      await soon(40);

      // An address outlives the connection where it was asked for.
      const ends = [];
      const server = net.createServer((s) => {
        if (ends.length) s.remoteAddress;
        s.resume().on('close', () => ends.push([s.remoteAddress, s.remoteFamily, typeof s.remotePort, s.localPort]));
      });
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      const { port } = server.address();
      for (const ask of [false, true]) {
        const c = net.connect(port, '127.0.0.1');
        const before = [c.remoteAddress, c.pending, c.readyState];
        await once(c, 'connect');
        if (ask) c.remoteAddress;
        c.cork();
        c.write('abc');
        console.log(c.bufferSize);
        c.uncork();
        console.log(before, c.pending, c.readyState, c.localPort === port, c.address().family, c.address().port === c.localPort);
        c.end();
        await once(c, 'close');
        console.log(c.bufferSize, c.remoteAddress, c.remotePort === port, c.localAddress, c.localPort, c.address(), c.readyState);
      }
      while (ends.length < 2) await soon(5);
      console.log(ends);
      server.close();
      clearInterval(running);
    })();
  `,
} satisfies ParityCase;
