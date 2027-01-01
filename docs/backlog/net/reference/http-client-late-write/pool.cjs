// keep-alive agent and pool; two or three requests. Bodies hashed; order of events of both.
const http = require('node:http');
const crypto = require('node:crypto');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const code = (e) => (e ? e.code || e.message : 'ok');
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 8);
let log = null;
process
  .removeAllListeners('uncaughtException')
  .on('uncaughtException', (e) => log?.push(`uncaught ${code(e)}`));
const big = (ch, n) => Buffer.alloc(n, ch);
async function scene(name, opts, body) {
  const l = [];
  log = l;
  const srvlog = [];
  const srv = http.createServer((q, s) => {
    const parts = [];
    const sum = () => {
      const b = Buffer.concat(parts);
      srvlog.push(`${q.url} ${b.length} ${sha(b)}`);
    };
    if (q.url.startsWith('/early')) {
      s.writeHead(413).end('no');
      q.on('error', () => {})
        .on('data', (c) => parts.push(c))
        .on('end', sum);
      return;
    }
    if (q.url.startsWith('/slow')) {
      setTimeout(
        () =>
          q
            .on('data', (c) => parts.push(c))
            .on('end', () => {
              sum();
              s.end(`own ${q.url}`);
            }),
        30,
      );
      return;
    }
    if (q.url.startsWith('/never')) {
      q.on('error', () => {}).resume();
      return;
    }
    if (q.url.startsWith('/cut')) {
      q.on('error', () => {});
      q.once('data', () => q.socket.destroy());
      return;
    }
    q.on('error', () => {})
      .on('data', (c) => parts.push(c))
      .on('end', () => {
        sum();
        s.end(`own ${q.url}`);
      });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const agent = new http.Agent({ keepAlive: true, ...opts });
  let open = 0;
  let all;
  const done = new Promise((r) => {
    all = r;
  });
  const make = (tag, path, method = 'POST', extra = {}) => {
    open++;
    const req = http.request({
      port: srv.address().port,
      host: '127.0.0.1',
      agent,
      method,
      path,
      ...extra,
    });
    const p = (x) => l.push(`${tag} ${x}`);
    req.on('socket', (s) => {
      p('socket');
      s.on('free', () => p('free'));
      s.on('close', () => p('sockclose'));
    });
    req
      .on('finish', () => p('finish'))
      .on('error', (e) => p(`error ${code(e)}`))
      .on('drain', () => p('drain'))
      .on('timeout', () => p('timeout'));
    req.on('response', (res) => {
      const b = [];
      p(`response ${res.statusCode}`);
      res
        .on('data', (c) => b.push(c))
        .on('end', () => p(`end ${Buffer.concat(b)}`))
        .on('close', () => p('resclose'))
        .on('error', (e) => p(`reserror ${code(e)}`));
    });
    req.on('close', () => {
      p('close');
      if (--open === 0) setTimeout(() => open === 0 && all(), 15);
    });
    return req;
  };
  await body({ make, l, agent, cb: (x) => (e) => l.push(`${x} ${code(e)}`) });
  await Promise.race([done, sleep(700)]);
  const pool = `${Object.values(agent.freeSockets).flat().length}/${Object.values(agent.sockets).flat().length}/${Object.values(agent.requests).flat().length}`;
  console.log(`${name}: ${l.join(', ')} || ${srvlog.join(' ; ')} || pool ${pool}`);
  log = null;
  agent.destroy();
  srv.closeAllConnections();
  srv.close();
  await sleep(5);
}
(async () => {
  for (const max of [1, 2])
    for (const [b, n] of [
      ['small', 5],
      ['big', 400000],
    ]) {
      const o = { maxSockets: max };
      const t = `max${max} ${b} `;
      await scene(`${t}two at once`, o, ({ make, cb }) => {
        const a = make('1', '/a');
        const c = make('2', '/b');
        a.write(big('a', n), cb('1 wcb'));
        a.end(big('A', n), cb('1 endcb'));
        c.write(big('b', n), cb('2 wcb'));
        c.end(big('B', n), cb('2 endcb'));
      });
      await scene(`${t}second in finish`, o, ({ make, cb }) => {
        const a = make('1', '/a');
        a.on('finish', () => make('2', '/b').end(big('b', n), cb('2 endcb')));
        a.write(big('a', n));
        setTimeout(() => a.end(big('A', n), cb('1 endcb')), 15);
      });
      await scene(`${t}second after end on connected`, o, ({ make, cb }) => {
        const a = make('1', '/a');
        a.write(big('a', n));
        setTimeout(() => {
          a.write(big('x', n), cb('1 wcb'));
          a.end(cb('1 endcb'));
          make('2', '/b').end(big('b', n), cb('2 endcb'));
        }, 15);
      });
      await scene(`${t}slow, second in finish`, o, ({ make, cb }) => {
        const a = make('1', '/slow');
        a.on('finish', () => make('2', '/b').end(big('b', n), cb('2 endcb')));
        a.write(big('a', n));
        setTimeout(() => a.end(big('A', n), cb('1 endcb')), 10);
      });
      for (const where of ['resend', 'reqclose', 'finish', 'tick'])
        for (const late of [false, true])
          await scene(
            `${t}early, next in ${where}${late ? ', late write' : ''}`,
            o,
            ({ make, cb }) => {
              const a = make('1', '/early');
              const next = () => make('2', '/b').end(big('b', n), cb('2 endcb'));
              if (where === 'reqclose') a.on('close', next);
              if (where === 'finish') a.on('finish', next);
              a.on('response', (r) =>
                r.on('end', () => {
                  a.write('q', cb('1 wcb'));
                  a.end(cb('1 endcb'));
                  if (late) queueMicrotask(() => a.end('z', cb('1 late')));
                  if (where === 'resend') next();
                  if (where === 'tick') process.nextTick(next);
                }),
              );
              a.write('a');
            },
          );
      await scene(`${t}early waiting second`, o, ({ make, cb }) => {
        const a = make('1', '/early');
        make('2', '/b').end(big('b', n), cb('2 endcb'));
        a.on('response', (r) =>
          r.on('end', () => {
            a.end(cb('1 endcb'));
          }),
        );
        a.write('a');
      });
      await scene(`${t}agent.destroy after end`, o, ({ make, cb, agent }) => {
        const a = make('1', '/a');
        a.write('a');
        setTimeout(() => {
          a.write('b', cb('1 wcb'));
          a.end(big('A', n), cb('1 endcb'));
          agent.destroy();
        }, 15);
      });
      await scene(`${t}agent.destroy in finish`, o, ({ make, cb, agent }) => {
        const a = make('1', '/a');
        a.on('finish', () => agent.destroy());
        a.write('a');
        setTimeout(() => a.end('A', cb('1 endcb')), 15);
      });
      await scene(`${t}cut after end`, o, ({ make, cb }) => {
        const a = make('1', '/cut');
        a.write(big('a', n));
        a.end(big('A', n), cb('1 endcb'));
      });
      await scene(`${t}cut, end later`, o, ({ make, cb }) => {
        const a = make('1', '/cut');
        a.write('a', cb('1 wcb'));
        setTimeout(() => a.end('b', cb('1 endcb')), 30);
      });
      await scene(`${t}timeout`, o, ({ make, cb }) => {
        const a = make('1', '/never', 'POST', { timeout: 40 });
        a.on('timeout', () => a.destroy());
        a.write('a');
        setTimeout(() => {
          a.write('b', cb('1 wcb'));
          a.end(cb('1 endcb'));
        }, 10);
      });
    }
})();
