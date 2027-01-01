// The context a write()'s callback runs in when end() comes a tick later in another one. Domain; a store made between; both orders; a throw.
const http = require('node:http');
const domain = require('node:domain');
const { AsyncLocalStorage } = require('node:async_hooks');
const name = () => (process.domain ? process.domain.name : 'null');
const gaps = {
  same: (f) => f(),
  tick: (f) => process.nextTick(f),
  job: (f) => queueMicrotask(f),
  imm: (f) => setImmediate(f),
};
const D = (n) => {
  const d = domain.create();
  d.name = n;
  d.on('error', (e) => d.out?.push(`${n} caught ${e.message}`));
  return d;
};
const scenes = {
  'no domain / d': () => ({
    w: (f) => f(),
    e: (() => {
      const d = D('ender');
      return (f) => d.run(f);
    })(),
    at: name,
  }),
  'd / no domain': () => ({
    w: (() => {
      const d = D('writer');
      return (f) => d.run(f);
    })(),
    e: (f) => f(),
    at: name,
  }),
  'd1 / d2': () => {
    const a = D('writer');
    const b = D('ender');
    return { w: (f) => a.run(f), e: (f) => b.run(f), at: name };
  },
  'd1 / d2, cb exits': () => {
    const a = D('writer');
    const b = D('ender');
    return {
      w: (f) => a.run(f),
      e: (f) => b.run(f),
      at: () => {
        const n = name();
        process.domain?.exit();
        return `${n}>${name()}`;
      },
    };
  },
  'no domain / d, cb throws': (out) => {
    const d = D('ender');
    d.out = out;
    return { w: (f) => f(), e: (f) => d.run(f), at: name, boom: true };
  },
  'store made between': () => {
    let s;
    return {
      w: (f) => f(),
      e: (f) => {
        s = new AsyncLocalStorage();
        s.run('ender', f);
      },
      at: () => String(s.getStore()),
    };
  },
};
const row = (scene, gap, server) =>
  new Promise((done) => {
    const out = [];
    const onUncaught = (e) => out.push(`uncaught ${e.message}`);
    process.on('uncaughtException', onUncaught);
    const srv = http.createServer((q, s) =>
      server === 'early' ? s.writeHead(413).end('no') : q.resume().on('end', () => s.end('ok')),
    );
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const { w, e, at, boom } = scenes[scene](out);
      const act = () => {
        w(() =>
          req.write('b', () => {
            out.push(`writecb ${at()}`);
            if (boom) throw new Error('boom');
          }),
        );
        gaps[gap](() => e(() => req.end(() => out.push(`endcb ${at()}`))));
      };
      const req = http.request(
        { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' },
        (res) => res.resume().on('end', () => server === 'early' && act()),
      );
      req.on('close', () =>
        setTimeout(() => {
          process.off('uncaughtException', onUncaught);
          agent.destroy();
          srv.closeAllConnections();
          srv.close(() => done(out.join(', ')));
        }, 5),
      );
      req.write('a', () => server === 'echo' && setImmediate(act));
    });
  });
(async () => {
  // The store scene first: nothing of AsyncLocalStorage is made before it.
  for (const scene of [
    'store made between',
    ...Object.keys(scenes).filter((s) => s !== 'store made between'),
  ])
    for (const server of ['early', 'echo'])
      for (const gap of Object.keys(gaps))
        console.log(`${[scene, server, gap].join(' ; ')}: ${await row(scene, gap, server)}`);
})();
