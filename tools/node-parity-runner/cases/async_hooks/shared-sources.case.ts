import type { ParityCase } from '../../src/types.ts';

// 24 concurrent requests share what a server shares: a pool of connections (as `pg` keeps one; a
// `Duplex`, `net.Socket` carries no raw bytes), an emitter, `events.on`, an interval, a stream. Each
// callback reads the store Node gives it (a pooled connection's own events: a request before), each
// request its own after every `await`.
const c: ParityCase = {
  kind: 'cjs',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage, AsyncResource } = require('node:async_hooks');
    const { EventEmitter, on, once } = require('node:events');
    const { Duplex, PassThrough } = require('node:stream');
    const { setTimeout: sleep } = require('node:timers/promises');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore();
    const ids = Array.from({ length: 24 }, (_, i) => 'r' + i);
    const all = (f) => Promise.all(ids.map((id) => S.run(id, () => f(id))));
    // Per source: does each request keep its store, and which stores do the shared callbacks read.
    const report = (name, kept, shared) => console.log(name + ':', kept.every(Boolean), [...(shared ?? [])].join(' '), g());

    (async () => {
    const connect = () => {
      let rest = '';
      const socket = new Duplex({
        read() {},
        write(d, _, k) { const lines = (rest + d).split('\\n'); rest = lines.pop(); for (const l of lines) setTimeout(() => socket.push('got ' + l + '\\n'), l.length % 3); k(); },
      });
      setTimeout(() => socket.emit('connect'), 1);
      return socket;
    };
    const pool = (max, wrap) => {
      const idle = [], waiting = [], sockets = [], stores = new Set();
      const give = (client) => { const next = waiting.shift(); if (next) next(client); else idle.push(client); };
      const open = () => {
        const socket = connect(), client = { socket, done: null };
        sockets.push(socket);
        let rest = '';
        socket.on('connect', () => { stores.add('connect=' + g()); give(client); });
        socket.on('data', (d) => {
          stores.add('data=' + g());
          rest += d;
          if (!rest.endsWith('\\n')) return;
          const text = rest.trim(), { done } = client;
          rest = '';
          give(client);
          done(text);
        });
      };
      const query = (text, cb) => {
        const done = wrap(cb), go = (client) => { client.done = done; client.socket.write(text + '\\n'); };
        if (idle.length) return go(idle.pop());
        waiting.push(go);
        if (sockets.length < max) open();
      };
      return { query, stores, end: () => { for (const s of sockets) s.destroy(); } };
    };
    for (const [name, wrap] of [['socket pool', (f) => f], ['socket pool, AsyncResource', (f) => AsyncResource.bind(f)]]) {
      const p = pool(1, wrap), direct = new Set(), kept = [];
      await all(async (id) => {
        for (let i = 0; i < 3; i++) {
          const text = await new Promise((r) => p.query(id + '.' + i, (t) => { direct.add(g() === id ? 'own' : 'callback=' + g()); r(t); }));
          kept.push(text === 'got ' + id + '.' + i && g() === id);
          p.query(id, () => {});
          await null;
          kept.push(g() === id);
        }
      });
      report(name, kept, new Set([...p.stores, ...[...direct].sort()]));
      p.end();
    }

    {
      const bus = new EventEmitter().setMaxListeners(0), kept = [], shared = new Set();
      bus.on('x', (from) => shared.add(g() === from));
      await all(async (id) => {
        const mine = once(bus, 'done ' + id);
        for (let i = 0; i < 3; i++) { bus.emit('x', id); await sleep(i); kept.push(g() === id); }
        bus.emit('done ' + ids[(ids.indexOf(id) + 1) % ids.length]);
        await mine;
        kept.push(g() === id);
      });
      report('emitter', kept, shared);
    }
    {
      const bus = new EventEmitter().setMaxListeners(0), kept = [];
      const loops = all(async (id) => { let n = 0; for await (const [from] of on(bus, 'x')) { kept.push(g() === id); await null; kept.push(g() === id); if (++n === 6) break; } kept.push(g() === id); });
      for (const id of ids.slice(0, 6)) await S.run('emits ' + id, async () => { await sleep(1); bus.emit('x', id); });
      await loops;
      report('events.on', [...kept, kept.length === 24 * 13, bus.listenerCount('x') === 0]);
    }
    {
      const kept = [], shared = new Set(), due = [];
      let timer;
      await all(async (id) => {
        timer ??= setInterval(() => { shared.add(g()); for (const r of due.splice(0, 5)) r(); }, 1);
        for (let i = 0; i < 3; i++) { await new Promise((r) => due.push(r)); kept.push(g() === id); }
      });
      clearInterval(timer);
      report('one setInterval', kept, shared);
    }
    {
      const kept = [];
      await all((id) => new Promise((r) => { let n = 0; const t = setInterval(async () => { kept.push(g() === id); await null; kept.push(g() === id); if (++n === 3) { clearInterval(t); r(); } }, 1); }));
      report('own setInterval', kept);
    }
    {
      const log = new PassThrough(), kept = [], shared = new Set();
      let size = 0;
      log.on('data', (d) => { size += d.length; });
      await all(async (id) => {
        for (let i = 0; i < 3; i++) { await new Promise((r) => log.write('x', () => { shared.add(g() === id); r(); })); kept.push(g() === id); }
        const own = new PassThrough();
        setTimeout(() => S.run('writer', () => own.end('ab')), 1);
        for await (const _ of own) kept.push(g() === id);
        kept.push(g() === id);
      });
      report('stream', [...kept, size === 72], shared);
    }
    })();
  `,
};

export default c;
