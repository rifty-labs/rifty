import type { Cell } from './agent-matrix.ts';

/** agent-base spreads options, yields, then assigns the socket via super.createSocket. */
export function directCells(): Cell[] {
  const cells: [string, string][] = [
    [
      'reverse',
      `
      const {Agent} = require('agent-base');
      const starts = [];
      class A extends Agent {
        async connect(req, options) {
          await new Promise(resolve => starts.push(resolve));
          const log = req.log = [];
          const s = ctx.net.connect({...options}, function(...args) {
            log.push('cb', this === s, args.length, s.connecting);
          });
          log.push('connecting', s.connecting);
          s.once('connect', () => log.push('connect'));
          s.once('ready', () => log.push('ready'));
          await require('events').once(s, 'connect');
          req.once('socket', sock => log.push('same', sock === s, sock.connecting));
          return s;
        }
      }
      const agent = new A({maxSockets: 2});
      const send = id => new Promise(resolve => {
        const q = ctx.http.get(ctx.url('/echo?id=' + id), {agent}, r => {
          let body = '';
          r.on('data', c => body += c);
          r.on('end', () => resolve(JSON.parse(body).u + ' ' + q.log.join(' ')));
        });
        q.on('error', e => resolve(e.feature || e.message));
      });
      const pair = [send(1), send(2)];
      await Promise.resolve();
      starts.reverse().forEach(start => start());
      try { return (await Promise.all(pair)).join(' || '); } finally { agent.destroy(); }
    `,
    ],
    [
      'failure-drain',
      `
      const {Agent} = require('@npmcli/agent');
      class A extends Agent {
        connect(req, options) {
          return super.connect(req, req.path === '/fail'
            ? {...options, localAddress:'bad'} : options);
        }
      }
      const agent = new A({maxSockets:1});
      try {
        const results = await Promise.all(['/fail','/fail','/echo?two','/echo?three'].map(path =>
          ctx.get({agent,path}, {brief:true})));
        return [...results, ctx.pool(agent)].join(' || ');
      } finally { agent.destroy(); }
    `,
    ],
    [
      'override',
      `
      let getters = 0;
      class G extends ctx.http.Agent {
        get createSocket() { getters++; return super.createSocket; }
      }
      class A extends ctx.http.Agent {
        createSocket(req,o,cb) { return super.createSocket(req,Object.freeze({...o}),cb); }
      }
      class B extends A {}
      const agent = new B();
      const key = 'createSocket';
      const log = [Object.hasOwn(new ctx.http.Agent(),key), Object.hasOwn(new G(),key), getters,
        Object.hasOwn(agent,key), agent.createSocket === A.prototype.createSocket,
        Object.keys(agent).includes(key)];
      const saved = A.prototype.createSocket;
      A.prototype.createSocket = function(...args) {
        log.push('updated',this===agent);
        return saved.apply(this,args);
      };
      try {
        const call = () => ctx.get({agent,path:'/echo'}, {brief:true});
        log.push(await call());
        const inherited = agent.createSocket;
        agent.createSocket = function(...args) {
          log.push('own',this===agent);
          return inherited.apply(this,args);
        };
        log.push(await call());
        return log.join(' ');
      } finally { agent.destroy(); }
    `,
    ],
    [
      'dispatch',
      `
      class Variadic extends ctx.http.Agent {
        createSocket(...args) { return [args.length,...args]; }
      }
      const a = new Variadic();
      const log = [a.createSocket(),a.createSocket(1),a.createSocket(1,2,3,4)];
      class A extends ctx.http.Agent {
        createSocket(...args) { return super.createSocket(...args); }
      }
      Object.defineProperty(A.prototype.createSocket,'call',{value:undefined});
      const agent = new A();
      try {
        log.push(await ctx.get({agent,path:'/echo'}, {brief:true}));
        return JSON.stringify(log);
      } finally { agent.destroy(); }
    `,
    ],
    [
      'callback',
      `
      const receiver = {};
      const log = [];
      class A extends ctx.http.Agent {
        createSocket(req,opts,cb,extra) {
          if (req.path === '/hold') {
            queueMicrotask(() => {
              const name = this.getName(opts);
              const next = this.requests[name].shift();
              delete this.requests[name];
              const value = this.createSocket(next,Object.freeze({...opts}),function(...args) {
                log.push('cb',this === receiver,args.length,args[2]);
                next.onSocket(args[1],args[0]);
              },'extra');
              log.push('return',value);
              cb(Object.assign(Error('stopped'),{code:'STOP'}));
            });
            return;
          }
          log.push('invoked',this === agent,arguments.length,extra);
          super.createSocket(req,opts,(err,s) => Reflect.apply(cb,receiver,[err,s,'tail']));
          return 123;
        }
      }
      const agent = new A({maxSockets:1});
      try {
        const hold = ctx.get({path:'/hold',agent},{brief:true});
        agent.maxSockets = 0;
        const next = ctx.get({path:'/echo',agent},{brief:true});
        agent.maxSockets = 1;
        return [...await Promise.all([hold,next]),...log].join(' ');
      } finally { agent.destroy(); }
    `,
    ],
    [
      'handoff',
      `
      const { Agent } = require('agent-base');
      class Forward extends Agent {
        constructor(next) { super({maxSockets:1}); this.next = next; }
        connect() { return this.next; }
      }
      const rows = [];
      for (const mode of ['getName','before','invalid','cancel','after','outer','inner','micro','live']) {
        const log = [];
        const failure = Error('original');
        const tag = ctx.tag();
        class Inner extends ctx.http.Agent {
          getName(opts) {
            if (mode === 'getName') throw failure;
            return super.getName(opts);
          }
          createSocket(q, opts, cb) {
            if (mode === 'before') throw failure;
            const assign = () => super.createSocket(q, opts, (err, socket) => {
              cb(err, socket);
              if (mode === 'inner') cb(failure);
            });
            if (mode === 'micro') return queueMicrotask(assign);
            assign();
            if (mode === 'after') throw failure;
          }
          createConnection(o) { return ctx.net.connect(o); }
        }
        const inner = new Inner(mode === 'invalid' ? {localAddress:'bad'} : {});
        const middle = new Forward(inner);
        const outer = new Forward(middle);
        if (mode === 'outer' || mode === 'micro') outer.createSocket = (q,o,cb) => {
          inner.addRequest(q,o);
          cb(failure);
        };
        const ac = new AbortController();
        const expectedCloses = ['after','outer','inner','micro'].includes(mode) ? 2 : 1;
        let closes = 0;
        let timer;
        try {
          await new Promise(resolve => {
            timer = setTimeout(() => { log.push('stalled'); resolve(); }, 3000);
            const q = ctx.http.get(ctx.url('/order?cell='+tag+'&t='+mode), {agent:outer, signal:ac.signal}, r => {
              log.push(r.statusCode);
              r.on('end', () => log.push('end'));
              r.resume();
            });
            q.on('error', e => log.push(e === failure ? 'original' : e.code || e.message));
            q.on('close', () => { log.push('close'); if (++closes === expectedCloses) resolve(); });
            if (mode === 'cancel') ac.abort();
          });
          rows.push([mode, log.join(','), await ctx.order(tag)].join(' '));
        } finally { clearTimeout(timer); outer.destroy(); middle.destroy(); inner.destroy(); }
      }
      return rows.join(' || ');
    `,
    ],
    [
      'lookup',
      `
      const {Agent} = require('@npmcli/agent');
      const agent = new Agent({dns: {lookup(h, o, cb) {
        cb(Object.assign(new Error('blocked'), {code: 'EPIN'}));
      }}});
      return ctx.get({agent, host:'localhost', path:'/echo'}, {brief:true});
    `,
    ],
    [
      'proxy',
      `
      const {Agent} = require('@npmcli/agent');
      const agent = new Agent({proxy:'http://u:p@127.0.0.1:' + ctx.other, noProxy:[]});
      try { return await ctx.get({agent, url:ctx.url('/echo')}, {brief:true}); }
      finally { agent.destroy(); }
    `,
    ],
    [
      'live-proxy',
      `
      const {HttpsProxyAgent} = require('https-proxy-agent');
      const agent = new HttpsProxyAgent('http://127.0.0.1:' + ctx.other, {maxSockets:1});
      const log = [];
      try {
        await new Promise(resolve => {
          const req = ctx.http.get(ctx.url('/via'), {agent}, r => { log.push(r.statusCode); r.resume(); });
          req.on('error', e => log.push(e.feature || e.message));
          req.on('close', () => { log.push('close'); resolve(); });
        });
        await new Promise(resolve => setImmediate(resolve));
        return [log.join(','), agent.totalSocketCount, Object.values(agent.requests).flat().length].join(' ');
      } finally { agent.destroy(); }
    `,
    ],
    [
      'encoding',
      `
      const {Agent} = require('@npmcli/agent');
      const agent = new Agent({encoding:'bad'});
      return ctx.get({agent, path:'/echo'}, {brief:true});
    `,
    ],
    [
      'invalid',
      `
      const {Agent} = require('@npmcli/agent');
      const agent = new Agent({localAddress:'bad'});
      return ctx.get({agent, path:'/echo'}, {brief:true});
    `,
    ],
  ];
  return [
    ...cells.map(([name, code]) => ({
      id: `request/loopback/direct/${name}`,
      route: 'loopback' as const,
      packages: true as const,
      code,
    })),
    ...proxyCells(),
  ];
}

/** http-proxy-agent's connect renders the head itself, or a second time: neither goes past the proxy. */
function proxyCells(): Cell[] {
  const sends = {
    'end-later': "setTimeout(() => req.end('b'), 20)",
    'write-later': "setTimeout(() => { req.write('a'); setTimeout(() => req.end('b'), 20); }, 20)",
    'write,end-later': "req.write('a'); setTimeout(() => req.end('b'), 20)",
  };
  return (['loopback', 'egress'] as const).flatMap((route) =>
    Object.entries(sends).map(([name, send]) => ({
      id: `request/${route}/package/http-proxy-agent/${name}`,
      route,
      packages: true as const,
      code: `
      const {HttpProxyAgent} = require('http-proxy-agent');
      const agent = new HttpProxyAgent('http://127.0.0.1:' + ctx.other);
      const tag = ctx.tag();
      const answer = await new Promise(resolve => {
        const path = '/order?cell=' + tag + '&t=a';
        const req = ctx.http.request({...ctx.base, path, method:'POST', agent}, res => {
          res.resume();
          resolve('status ' + res.statusCode);
        });
        req.on('error', e => resolve('error ' + (e.code ?? e.name + ':' + e.message)));
        ${send};
      });
      await ctx.wait(60);
      return (await ctx.order(tag)) ? 'past the proxy' : answer;
    `,
    })),
  );
}
