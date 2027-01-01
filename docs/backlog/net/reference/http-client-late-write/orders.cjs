// event order of a request, one line per row: agent|framing|phase|server|program[|marks]
const http = require('node:http');
const filter = process.argv[2] || '';
const code = (e) => (e ? e.code || e.message : 'ok');
let log = null;
process
  .removeAllListeners('uncaughtException')
  .on('uncaughtException', (e) => log?.push(`uncaught ${code(e)}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const on = {
  tick: (f) => process.nextTick(f),
  job: (f) => queueMicrotask(f),
  imm: (f) => setImmediate(f),
  timer: (f) => setTimeout(f, 1),
};
// A program: steps run in turn; a string names where the rest runs.
const W = (x) => (r, l) => l.push(`write ${x} ${r.write(x, (e) => l.push(`cb ${x} ${code(e)}`))}`);
const Wn = (x) => (r) => r.write(x);
const Wt = (x) => (r, l) =>
  r.write(x, () => {
    l.push(`cb ${x} throws`);
    throw new Error(`boom ${x}`);
  });
const E = (r, l) => r.end((e) => l.push(`endcb ${code(e)}`));
const Eb = (x) => (r, l) => r.end(x, (e) => l.push(`endcb ${x} ${code(e)}`));
const En = (r) => r.end();
const Et = (r, l) =>
  r.end(() => {
    l.push('endcb throws');
    throw new Error('boom end');
  });
const D = (r, l) => {
  l.push('destroy');
  r.destroy();
};
const A = (r, l) => {
  l.push('abort()');
  r.abort();
};
const SD = (r, l) => {
  l.push('sock.destroy');
  r.socket?.destroy();
};
const WF = (r, l) => l.push(`wf ${r.writableFinished} d ${r.destroyed}`);
const M = (_r, l) => {
  for (const k of ['tick', 'job', 'imm']) on[k](() => l.push(k));
};
const programs = {
  end: [E],
  'end-none': [En],
  'end(b)': [Eb('B')],
  'w,end': [W('a'), E],
  'w,w,end(c)': [W('a'), W('b'), Eb('C')],
  'w|tick|end': [W('a'), 'tick', E],
  'w|job|end': [W('a'), 'job', E],
  'w|imm|end': [W('a'), 'imm', E],
  'w|tick|w|tick|end': [W('a'), 'tick', W('b'), 'tick', E],
  'w|tick|tick|tick|end': [W('a'), 'tick', 'tick', 'tick', E],
  'w|job|w|job|end': [W('a'), 'job', W('b'), 'job', E],
  'w|imm|w,end': [W('a'), 'imm', W('b'), E],
  'w|timer|w,w,end': [W('a'), 'timer', W('b'), W('c'), E],
  'w,w|tick|end(c)': [W('a'), W('b'), 'tick', Eb('C')],
  'w,end in cb': [
    (r, l) =>
      r.write('a', () => {
        l.push('cb a');
        E(r, l);
      }),
  ],
  'w,w in cb,end': [
    (r, l) =>
      r.write('a', () => {
        l.push('cb a');
        r.writableEnded || r.finished || W('n')(r, l);
      }),
    W('b'),
    'imm',
    E,
  ],
  'w,end,w after': [W('a'), E, W('z')],
  'end,w after|tick': [E, 'tick', W('z')],
  'end,end(z)|job': [E, 'job', Eb('Z')],
  'end,end(cb)': [E, E],
  'end|tick|end(cb)': [E, 'tick', E],
  'w,end,wf|tick|wf': [W('a'), E, WF, 'tick', WF],
  'w,destroy': [W('a'), D],
  'w,w,destroy': [W('a'), W('b'), D],
  'w|tick|destroy': [W('a'), 'tick', D],
  'w|job|destroy': [W('a'), 'job', D],
  'w,end,destroy': [W('a'), E, D],
  'w,end|tick|destroy': [W('a'), E, 'tick', D],
  'w,end|job|destroy': [W('a'), E, 'job', D],
  'w,abort': [W('a'), A],
  'w,end,abort': [W('a'), E, A],
  'end(b),destroy': [Eb('B'), D],
  'w,end,sock.destroy': [W('a'), E, SD],
  'w,sock.destroy': [W('a'), SD],
  'w,sock.destroy,end': [W('a'), SD, E],
  'wT,w,end': [Wt('a'), W('b'), E],
  'w,wT,w,end': [W('a'), Wt('b'), W('c'), E],
  'w,endT': [W('a'), Et],
  'wT,wT,endT': [Wt('a'), Wt('b'), Et],
  'wT|imm|end': [Wt('a'), W('b'), 'imm', E],
  'cork,w,w,uncork,end': [(r) => r.cork(), W('a'), W('b'), (r) => r.uncork(), E],
  'cork,w,w,end': [(r) => r.cork(), W('a'), W('b'), E],
  'w,cork,w,end': [W('a'), (r) => r.cork(), W('b'), E],
  'flush,end': [(r) => r.flushHeaders(), E],
  'flush,w,end': [(r) => r.flushHeaders(), W('a'), E],
  'flush|imm|w,end': [(r) => r.flushHeaders(), 'imm', W('a'), E],
  'w empty,end': [W(''), E],
  'wn,wn,end-none': [Wn('a'), Wn('b'), En],
  'w,end,marks': [W('a'), E, M],
  'end,marks': [E, M],
  'w,w,marks': [W('a'), W('b'), M, 'timer', E],
};
const sizes = (name) => (name.match(/(?<![a-zA-Z.])(w|wT|wn)(?![a-zA-Z])|\((b|c)\)/g) || []).length;
async function run(req, l, steps) {
  for (let i = 0; i < steps.length; i++) {
    if (typeof steps[i] === 'string') {
      const rest = steps.slice(i + 1);
      on[steps[i]](() => run(req, l, rest));
      return;
    }
    steps[i](req, l);
  }
}
// Synchronous: `run` has no await.
const servers = {
  echo: (q, s, got) => {
    q.on('data', (c) => got.push(c.toString()))
      .on('end', () => {
        got.push('<end>');
        s.end('ok');
      })
      .on('error', (e) => got.push(`<${code(e)}>`));
  },
  early: (q, s, got) => {
    s.writeHead(413).end('no');
    q.on('data', (c) => got.push(c.toString()))
      .on('end', () => got.push('<end>'))
      .on('error', (e) => got.push(`<${code(e)}>`));
  },
  earlyclose: (q, s, _got) => {
    s.writeHead(413, { Connection: 'close' }).end('no');
    q.on('error', () => {}).resume();
  },
  cut: (q) => {
    q.on('error', () => {});
    q.socket.destroy();
  },
};
async function row(agentKind, framing, phase, server, name) {
  const l = [];
  log = l;
  const got = [];
  const srv = http.createServer((q, s) => servers[server](q, s, got));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const agent = agentKind === 'none' ? false : new http.Agent({ keepAlive: true });
  const headers = {};
  const steps = programs[name];
  if (framing === 'expect') headers.Expect = '100-continue';
  if (framing === 'cl')
    headers['Content-Length'] = sizes(name) + (phase === 'mid' || phase === 'inend' ? 1 : 0);
  const method = framing === 'get' ? 'GET' : 'POST';
  const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method, headers });
  req.on('socket', (s) => {
    l.push('socket');
    s.on('close', () => l.push('sock close'));
  });
  for (const k of ['finish', 'drain', 'continue', 'abort']) req.on(k, () => l.push(k));
  req.on('close', () => l.push('req close')).on('error', (e) => l.push(`error ${code(e)}`));
  req.on('response', (res) => {
    l.push(`response ${res.statusCode}`);
    res
      .on('data', () => l.push('data'))
      .on('close', () => l.push('res close'))
      .on('error', (e) => l.push(`res error ${code(e)}`));
    res.on('end', () => {
      l.push('res end');
      if (phase === 'inend') run(req, l, steps);
    });
  });
  const go = () => run(req, l, steps);
  if (phase === 'sync') go();
  else if (phase === 'onsocket') req.on('socket', go);
  else if (phase === 'sockettick') req.on('socket', () => process.nextTick(go));
  else if (phase === 'onconnect') {
    req.on('socket', (s) => s.on('connect', go));
  } else if (phase === 'oncontinue') req.on('continue', go);
  else if (phase === 'mid') {
    req.write('0');
    setTimeout(go, 15);
  } else if (phase === 'inend') req.write('0');
  for (let left = 60; left && !l.includes('req close'); left--) await sleep(5);
  await sleep(12);
  const line = `${l.join(', ')} || ${got.join('')}`;
  log = null;
  if (agent) agent.destroy();
  req.destroy();
  srv.closeAllConnections();
  srv.close();
  await sleep(0);
  return line;
}
(async () => {
  const combos = [];
  for (const agent of ['none', 'ka'])
    for (const framing of ['chunked', 'cl', 'get', 'expect'])
      for (const phase of [
        'sync',
        'onsocket',
        'sockettick',
        'onconnect',
        'mid',
        'inend',
        'oncontinue',
      ])
        for (const server of Object.keys(servers)) {
          if ((framing === 'expect') !== (phase === 'oncontinue')) continue;
          if (framing === 'get' && phase !== 'sync' && phase !== 'onsocket') continue;
          if (phase === 'inend' && !server.startsWith('early')) continue;
          if (phase !== 'inend' && server === 'earlyclose') continue;
          if (phase === 'mid' && server !== 'echo') continue;
          combos.push([agent, framing, phase, server]);
        }
  for (const c of combos)
    for (const name of Object.keys(programs)) {
      if (c[1] === 'get' && /w/.test(name.replace('wf', ''))) continue;
      const key = [...c, name].join(' ; ');
      if (!key.includes(filter)) continue;
      console.log(`${key}: ${await row(...c, name)}`);
    }
})();
