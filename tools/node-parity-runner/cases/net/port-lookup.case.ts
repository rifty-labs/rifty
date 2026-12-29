import type { ParityCase } from '../../src/types.ts';

// A client that resolves names itself (nodemailer): its `lookup` is asked, and its answer is the connection's.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const net = require('node:net');
    const { once } = require('node:events');
    const running = setInterval(() => {}, 1000);
    const tell = (name, options, act = () => {}) => new Promise((ok) => {
      const out = [];
      const c = net.connect(options);
      for (const event of ['lookup', 'connect', 'data', 'end', 'error', 'close'])
        c.on(event, (...args) => out.push([event, ...args.map((v) => v && v.code || v)].join(' ')));
      act(c);
      c.on('close', () => { console.log(name, out.join(', ')); ok(); });
    });
    const server = net.createServer((s) => s.on('error', () => {}).end('hello'));
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      const to = (lookup, more) => ({ port, host: 'localhost', lookup, ...more });
      await tell('all', to((host, options, cb) => {
        console.log(host, options.all, options.hints);
        setImmediate(cb, null, [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }]);
      }, { autoSelectFamily: true }));
      await tell('one', to((host, options, cb) => {
        console.log(host, options.all);
        cb(null, '127.0.0.1', 4);
      }, { autoSelectFamily: false }));
      await tell('family', to((host, options, cb) => {
        console.log(host, options.all, options.family);
        cb(null, '127.0.0.1', 4);
      }, { family: 4 }));
      await tell('fails', to((host, options, cb) => cb(Object.assign(new Error('no'), { code: 'ENOTFOUND' }))));
      // The answer sends the connection out: a client that leaves right after it was at the server.
      let peers = 0;
      server.on('connection', () => peers++);
      const local = [{ address: '127.0.0.1', family: 4 }];
      const later = (answer) => (host, options, cb) => setImmediate(() => answer(cb));
      const leave = (when) => async (c) => { when === 'at once' || await once(c, 'lookup'); c.destroy(); };
      await tell('left at once', to(later((cb) => cb(null, local))), leave('at once'));
      await tell('left as it was told', to(later((cb) => cb(null, local))), leave('told'));
      await tell('left behind the answer', to(later((cb) => cb(null, local))), (c) => c.once('lookup', () => process.nextTick(() => c.destroy())));
      await new Promise((ok) => setTimeout(ok, 50));
      console.log('were there', peers);
      await tell('left at the first of two', to(later((cb) => cb(null, [...local, ...local]))), (c) => c.once('lookup', () => c.destroy()));
      await tell('answers twice', to(later((cb) => { cb(null, local); cb(null, local); })));
      await tell('fails behind its answer', to(later((cb) => { cb(null, local); cb(new Error('late')); })));
      await tell('no address', to(later((cb) => cb(null, [{ address: 'x', family: 4 }]))));
      await tell('no family', to(later((cb) => cb(null, [{ address: '127.0.0.1', family: 7 }]))));
      await tell('nothing', to(later((cb) => cb(null)), { family: 4 }));
      for (const family of ['IPv4', 'IPv6'])
        await tell(family, to((host, options, cb) => { console.log(host, JSON.stringify(options)); cb(null, '127.0.0.1', 4); }, { family }));
      const six = net.createServer((s) => s.end());
      await new Promise((ok) => six.listen(0, '::1', ok));
      await tell('the answer is the address', { port: six.address().port, host: 'localhost', family: 6, lookup: later((cb) => cb(null, '::1', 6)) },
        (c) => c.on('connect', () => console.log(c.remoteAddress, c.remoteFamily, c.localAddress)));
      six.close();
      await tell('not a text', to(later((cb) => cb(null, Buffer.from('127.0.0.1'), 4)), { family: 4 }));
      await tell('one for all', to(later((cb) => cb(null, '127.0.0.1', 4))));
      await tell('address', { port, host: '127.0.0.1', lookup() { console.log('not asked'); } });
      for (const own of [{ lookup() { throw new Error('mine'); } }, Object.create({ lookup() { throw new Error('inherited'); } })])
        try { net.connect(Object.assign(own, { port, host: 'localhost' })); console.log('no throw'); } catch (e) { console.log('threw', e.message); }
      try { net.connect(to('x')); } catch (e) { console.log(e.code, e.message); }
      clearInterval(running);
      server.close();
    });
  `,
} satisfies ParityCase;
