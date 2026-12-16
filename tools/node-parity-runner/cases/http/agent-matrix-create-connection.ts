/** _http_client.js:220,420. The socket factory runs only without an agent. */
import type { Cell } from './agent-matrix.ts';

/** A request with `createConnection` `fn` (and `extra` options); its log, then `calls=`. */
function withCreateConnection(fn: string, extra = ''): string {
  return `let calls = 0; const fn = ${fn}; const out = await Promise.race([ctx.wait(400).then(() => 'no answer'), new Promise((r) => { let q; try { q = ctx.http.get({ host: ctx.base.host, port: ctx.base.port, path: '/echo', createConnection: (...a) => { calls++; return fn(...a); }${extra} }, (s) => { let b = ''; s.on('data', (x) => (b += x)); s.on('end', () => r('status ' + s.statusCode + ' body ' + b.slice(0, 24))); }); } catch (e) { return r('THROW ' + (e.code ?? e.message)); } q.on('error', (e) => r('error ' + (e.code ?? e.name))); })]); return out + ' calls=' + calls;`;
}

export function createConnectionCells(): Cell[] {
  const cells: [string, string][] = [
    ['own-target', withCreateConnection('(o) => ctx.net.connect(o.port, o.host)')],
    [
      'callback',
      withCreateConnection('(o, done) => { const s = ctx.net.connect(o, () => done(null, s)); }'),
    ],
    ['fresh', withCreateConnection('(o) => ctx.net.connect({port:o.port, host:o.host})')],
    [
      'nested',
      withCreateConnection(`(o, done) => {
      const a = new ctx.http.Agent();
      a.createConnection = opts => ctx.net.connect(opts);
      const inner = ctx.http.get({...ctx.base, agent:a}, res => res.resume());
      inner.on('error',done);
      inner.on('socket', s => s.on('connect', () => done(null,ctx.net.connect(o))));
    }`),
    ],
    [
      'nested-positional',
      withCreateConnection(`(o, done) => {
      const agent = new ctx.http.Agent();
      agent.createConnection = opts => ctx.net.connect(opts.port, opts.host);
      ctx.http.get({...ctx.base, port: ctx.other, agent}, r => {
        r.on('end', () => done(null, ctx.net.connect(o)));
        r.resume();
      }).on('error',done);
    }`),
    ],
    [
      'lookup-before-assignment',
      `
      const events = [];
      const agent = new ctx.http.Agent();
      agent.createConnection = (o, done) => {
        const socket = ctx.net.connect(o);
        socket.on('lookup', err => events.push('lookup ' + err.code));
        socket.once('error', err => done(Error('wrapped: ' + err.message)));
      };
      return Promise.race([ctx.wait(1000).then(() => 'no answer'), new Promise(resolve => {
        const req = ctx.http.get({host: 'registry.invalid', agent, lookup(host, opts, cb) {
          setImmediate(() => cb(Object.assign(Error('no address'), {code:'ETEST'})));
        }});
        req.on('socket', () => events.push('socket'));
        req.on('error', err => events.push(err.message));
        req.on('close', () => resolve(events.join(',')));
      })]);
    `,
    ],
    ['string-port', withCreateConnection('(o) => ctx.net.connect(String(o.port), o.host)')],
    [
      'later',
      withCreateConnection(`(o, done) => {
      setImmediate(() => {
        try { done(null, ctx.net.connect(o.port, o.host)); }
        catch (e) { done(e); }
      });
    }`),
    ],
    [
      'twice',
      withCreateConnection(`(o, done) => {
      const s = ctx.net.connect(o);
      done(null, s);
      done(Error('late'));
      return s;
    }`),
    ],
    [
      'queued-tls',
      `
      const agent = new ctx.https.Agent({ maxSockets: 1 });
      let count = 0;
      agent.createConnection = function(o) {
        if (++count === 1) return ctx.https.Agent.prototype.createConnection.call(this, o);
        return require('node:tls').connect(o);
      };
      const send = () => new Promise(resolve => {
        const q = ctx.https.get({ host:'127.0.0.1', port:ctx.dead, agent }, r => {
          r.resume(); resolve(r.statusCode);
        });
        q.on('error', e => resolve(e.feature || e.code));
      });
      return (await Promise.race([Promise.all([send(), send(), send()]), ctx.wait(1000).then(() => ['no answer'])])).join(',');
    `,
    ],
    ['other-target', withCreateConnection('(o) => ctx.net.connect(ctx.other, o.host)')],
    [
      'with-agent',
      withCreateConnection(
        '(o) => ctx.net.connect(ctx.other, o.host)',
        ', agent: new ctx.http.Agent()',
      ),
    ],
    ['throws', withCreateConnection("() => { throw new Error('boom'); }")],
    ['returns-nothing', withCreateConnection('() => undefined')],
  ];
  for (const owner of ['agent', 'factory']) {
    for (const mode of ['preabort', 'abort', 'throw', 'error', 'no-end', 'timeout', 'setTimeout']) {
      cells.push([
        `lookup/${owner}/${mode}`,
        `const mode = '${mode}', events = [], ac = new AbortController();
        if (mode === 'preabort') ac.abort();
        const options = {host: 'registry.invalid', signal: ac.signal, lookup(host, opts, cb) {
          events.push('lookup');
          if (mode === 'throw') throw Error('resolver');
          if (mode === 'error' || mode === 'no-end') setImmediate(() => cb(Error('lookup failed')));
        }};
        if (mode === 'timeout') options.timeout = 20;
        const connect = o => ctx.net.connect(o);
        if ('${owner}' === 'agent') {
          options.agent = new ctx.http.Agent();
          options.agent.createConnection = connect;
        } else options.createConnection = connect;
        return Promise.race([ctx.wait(1000).then(() => 'no answer'), new Promise(resolve => {
          const finish = () => resolve(events.join(','));
          let req;
          try { req = ctx.http.request(options); }
          catch (e) { if (e.feature) throw e; events.push('throw ' + e.message); return finish(); }
          req.on('socket', socket => {
            events.push('socket');
            if (mode === 'abort') ac.abort();
            if (mode === 'setTimeout') {
              req.setTimeout(1000);
              events.push('armed ' + !!socket.timeout);
              req.destroy();
            }
          });
          req.on('timeout', () => { events.push('timeout'); req.destroy(); });
          req.on('finish', () => events.push('finish'));
          req.on('error', e => { if(e.feature) return resolve('error '+e.name+':'+e.message); events.push(e.code || e.message); if (mode === 'throw') finish(); });
          req.on('close', () => { events.push('close'); finish(); });
          if (mode !== 'no-end') req.end();
        })]);`,
      ]);
    }
  }
  return cells.map(([name, code]) => ({
    id: `request/loopback/create-connection/${name}`,
    route: 'loopback',
    code,
  }));
}
