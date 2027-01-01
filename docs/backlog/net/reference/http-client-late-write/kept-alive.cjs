// An early answer that keeps its connection, and what can undo that: servers, agents, starts, moments of end().
const http = require('node:http');
const net = require('node:net');
const filter = process.argv[2] || '';
let log = null;
process.on('uncaughtException', (e) => log?.push(`uncaught ${e.code || e.message}`));
const H = (f, o) => () => {
  const s = http.createServer((q, r) => {
    if (q.url === '/2') return q.resume().on('end', () => r.end('two'));
    q.on('error', () => {});
    f(q, r, s);
  });
  Object.assign(s, o);
  return s;
};
const raw = (text, fin) => () =>
  net.createServer((s) => {
    s.on('error', () => {}).once('data', () => {
      s.write(text);
      if (fin) s.end();
    });
  });
const KA = 'Connection: keep-alive\r\n';
const servers = {
  plain: H((_q, r) => r.writeHead(413).end('no')),
  'chunked+trailer': H((_q, r) => {
    r.writeHead(413, { Trailer: 'x-t' });
    r.write('n');
    r.addTrailers({ 'x-t': '1' });
    r.end('o');
  }),
  'Keep-Alive timeout=0': H((_q, r) =>
    r.writeHead(413, { Connection: 'keep-alive', 'Keep-Alive': 'timeout=0' }).end('no'),
  ),
  'Keep-Alive max=1': H((_q, r) =>
    r.writeHead(413, { Connection: 'keep-alive', 'Keep-Alive': 'timeout=5, max=1' }).end('no'),
  ),
  'keepAliveTimeout 1': H((_q, r) => r.writeHead(413).end('no'), { keepAliveTimeout: 1 }),
  'keepAliveTimeout 0': H((_q, r) => r.writeHead(413).end('no'), { keepAliveTimeout: 0 }),
  'maxRequestsPerSocket 1': H((_q, r) => r.writeHead(413).end('no'), { maxRequestsPerSocket: 1 }),
  'early hints': H((_q, r) => {
    r.writeEarlyHints({ link: '</a>; rel=preload' });
    r.writeHead(413).end('no');
  }),
  'two 102': H((_q, r) => {
    r.writeProcessing();
    r.writeProcessing();
    r.writeHead(413).end('no');
  }),
  204: H((_q, r) => r.writeHead(204).end()),
  304: H((_q, r) => r.writeHead(304).end()),
  '204 CL 0': H((_q, r) => r.writeHead(204, { 'content-length': 0 }).end()),
  'empty 200': H((_q, r) => r.end()),
  'destroys after': H((q, r) => r.writeHead(413).end('no', () => q.socket.destroy())),
  'closes idle after': H((_q, r, s) =>
    r.writeHead(413).end('no', () => setImmediate(() => s.closeAllConnections())),
  ),
  'reads 5ms later': H((q, r) => {
    r.writeHead(413).end('no');
    setTimeout(() => q.resume(), 5);
  }),
  'slow body': H((_q, r) => {
    r.write('n');
    setTimeout(() => r.end('o'), 4);
  }),
  'no length': H((_q, r) => {
    r.removeHeader('Content-Length');
    r.removeHeader('Transfer-Encoding');
    r.write('no');
    r.end();
  }),
  'no length, keep-alive said': H((_q, r) => {
    r.setHeader('Connection', 'keep-alive');
    r.removeHeader('Content-Length');
    r.removeHeader('Transfer-Encoding');
    r.write('no');
    r.end();
  }),
  'raw KA CL': raw(`HTTP/1.1 413 X\r\n${KA}Content-Length: 2\r\n\r\nno`),
  'raw KA CL FIN': raw(`HTTP/1.1 413 X\r\n${KA}Content-Length: 2\r\n\r\nno`, true),
  'raw KA no length FIN': raw(`HTTP/1.1 413 X\r\n${KA}\r\nno`, true),
  'raw KA gzip FIN': raw(`HTTP/1.1 413 X\r\n${KA}Transfer-Encoding: gzip\r\n\r\nno`, true),
  'raw KA chunked': raw(
    `HTTP/1.1 413 X\r\n${KA}Transfer-Encoding: chunked\r\n\r\n2\r\nno\r\n0\r\n\r\n`,
  ),
  'raw CL': raw('HTTP/1.1 413 X\r\nContent-Length: 2\r\n\r\nno'),
  'raw 1.0 CL FIN': raw('HTTP/1.0 413 X\r\nContent-Length: 2\r\n\r\nno', true),
  'raw 1.0 KA CL': raw(`HTTP/1.0 413 X\r\n${KA}Content-Length: 2\r\n\r\nno`),
  'raw 1.0 KA CL FIN': raw(`HTTP/1.0 413 X\r\n${KA}Content-Length: 2\r\n\r\nno`, true),
  'raw KA extra bytes': raw(`HTTP/1.1 413 X\r\n${KA}Content-Length: 2\r\n\r\nnoXX`),
  'raw KA two answers': raw(
    `HTTP/1.1 413 X\r\n${KA}Content-Length: 2\r\n\r\nnoHTTP/1.1 200 X\r\n${KA}Content-Length: 2\r\n\r\nok`,
  ),
};
const agents = {
  ka: () => new http.Agent({ keepAlive: true }),
  'ka max1 queue': () => new http.Agent({ keepAlive: true, maxSockets: 1 }),
  'ka total1 queue': () => new http.Agent({ keepAlive: true, maxTotalSockets: 1 }),
  'max1, no ka': () => new http.Agent({ maxSockets: 1 }),
  'ka free0': () => new http.Agent({ keepAlive: true, maxFreeSockets: 0 }),
  'false+header': () => false,
  global: () => undefined,
  'ka timeout': () => new http.Agent({ keepAlive: true, timeout: 30 }),
};
const starts = {
  PUT: ['PUT', {}, (r) => r.write('a')],
  'PUT CL': ['PUT', { 'content-length': 2 }, (r) => r.write('a')],
  'PUT expect': ['PUT', { Expect: '100-continue' }, () => {}],
  'HEAD flush': ['HEAD', {}, (r) => r.flushHeaders()],
  'GET flush': ['GET', {}, (r) => r.flushHeaders()],
  'PUT TE+trailer': ['PUT', { 'Transfer-Encoding': 'chunked', Trailer: 'x' }, (r) => r.write('a')],
};
const moments = {
  response: (_res, f) => f(),
  end: (res, f) => res.on('end', f),
  close: (res, f) => res.on('close', f),
  'end+tick': (res, f) => res.on('end', () => process.nextTick(f)),
  'end+imm': (res, f) => res.on('end', () => setImmediate(f)),
  'end+30ms': (res, f) => res.on('end', () => setTimeout(f, 30)),
};
const late = (r, l) =>
  process.nextTick(() => {
    l.push(`late d=${r.destroyed}`);
    r.write('z', (e) => l.push(`latecb ${e?.code}`));
  });
const acts = {
  'end,late': (r, l) => {
    r.end(() => l.push('endcb'));
    late(r, l);
  },
  'end(x),late': (r, l) => {
    r.end('x', () => l.push('endcb'));
    late(r, l);
  },
  'end,destroy': (r, l) => {
    r.end(() => l.push('endcb'));
    r.destroy();
    process.nextTick(() => l.push('tick'));
  },
  'end,sock.destroy': (r, l) => {
    r.end(() => l.push('endcb'));
    r.socket?.destroy();
    process.nextTick(() => l.push('tick'));
  },
  'setTimeout,end,late': (r, l) => {
    r.setTimeout(20, () => l.push('timeout'));
    r.end(() => l.push('endcb'));
    late(r, l);
  },
  'cork,end(x),late': (r, l) => {
    r.cork();
    r.end('x', () => l.push('endcb'));
    late(r, l);
  },
};
const row = (sn, an, st, mo, ac) =>
  new Promise((done) => {
    const l = [];
    log = l;
    const srv = servers[sn]();
    const socks = new Set();
    srv.on('connection', (s) => socks.add(s));
    srv.listen(0, '127.0.0.1', () => {
      const agent = agents[an]();
      const [method, h, go] = starts[st];
      const headers = { ...h };
      if (an === 'false+header') headers.Connection = 'keep-alive';
      const base = { port: srv.address().port, host: '127.0.0.1', agent };
      let over = false;
      let left = 1;
      const fin = () => {
        if (over) return;
        over = true;
        clearTimeout(t);
        const s = l.join(', ');
        log = null;
        if (agent) agent.destroy();
        req.destroy();
        for (const x of socks) x.destroy();
        srv.close(() => done(s));
      };
      const t = setTimeout(() => {
        l.push('TIMEOUT');
        fin();
      }, 250);
      const req = http.request({ ...base, method, headers, path: '/1' }, (res) => {
        l.push(`res ${res.statusCode}`);
        res
          .on('end', () => l.push('res end'))
          .on('error', (e) => l.push(`res error ${e.code}`))
          .resume();
        moments[mo](res, () => acts[ac](req, l));
      });
      req
        .on('finish', () => l.push('finish'))
        .on('error', (e) => l.push(`error ${e.code}`))
        .on('close', () => {
          l.push('close');
          if (!--left) setTimeout(fin, 8);
        });
      go(req);
      if (an.includes('queue')) {
        left++;
        const two = http.get({ ...base, path: '/2' }, (r) => {
          let b = '';
          r.on('data', (c) => {
            b += c;
          }).on('end', () => l.push(`2: ${b}`));
        });
        two
          .on('error', (e) => l.push(`2 error ${e.code}`))
          .on('close', () => {
            l.push('2 close');
            if (!--left) setTimeout(fin, 8);
          });
      }
    });
  });
(async () => {
  const keys = [];
  for (const sn of Object.keys(servers))
    for (const mo of Object.keys(moments))
      for (const ac of Object.keys(acts)) keys.push([sn, 'ka', 'PUT', mo, ac]);
  for (const an of Object.keys(agents))
    for (const sn of ['plain', 'chunked+trailer', '204', 'destroys after'])
      for (const st of Object.keys(starts))
        for (const mo of ['end', 'close', 'end+imm'])
          for (const ac of ['end,late', 'end(x),late', 'end,destroy']) {
            if (an.includes('queue') && sn === 'destroys after') continue;
            if (ac === 'end(x),late' && /HEAD|GET/.test(st)) continue;
            keys.push([sn, an, st, mo, ac]);
          }
  for (const k of keys) {
    const key = k.join(' ; ');
    if (key.includes(filter)) console.log(`${key}: ${await row(...k)}`);
  }
})();
