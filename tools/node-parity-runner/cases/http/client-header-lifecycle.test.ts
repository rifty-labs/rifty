/**
 * A request's `_header` step by step (`null`, the head as rendered, cleared by the program: what
 * http-cookie-agent and http-proxy-agent do), with `headersSent`, the header members and the head on
 * the wire. A head cleared after it went out stays on the wire in Node (`outputData` holds it, the
 * agents rewrite that); rifty keeps no such text: a second render, and a head of the program's own,
 * refuse by name.
 */
import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

function lifecycle(rows: string): ParityCase {
  return { kind: 'http', drainCapMs: 20_000, code: lifecycleCode(rows) };
}

function lifecycleCode(rows: string): string {
  return `
  const http = require('node:http');
  const net = require('node:net');
  // The runner's drain counts timers, not sockets.
  const alive = setInterval(() => {}, 1000);
  const shown = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
  (async () => {
    const heads = [];
    const bytes = net.createServer((s) => {
      let b = '';
      let got = false;
      s.on('data', (d) => {
        b += d;
        if (got || !b.includes('\\r\\n\\r\\n')) return;
        got = true;
        heads.push(b.slice(0, b.indexOf('\\r\\n\\r\\n') + 4));
        s.end('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nok');
      });
    });
    await new Promise((r) => bytes.listen(0, '127.0.0.1', r));
    const { port } = bytes.address();
    const h = '127.0.0.1:' + port;
    const state = (req) => [shown(req._header), req.headersSent, shown(req.getRawHeaderNames()), shown(req.getHeaders())].join(' ');
    const step = {
      null: ['_header = null', (r) => { r._header = null; }],
      empty: ["_header = ''", (r) => { r._header = ''; }],
      render: ['_implicitHeader()', (r) => r._implicitHeader()],
      set: ['setHeader(x-b)', (r) => { r.setHeader('x-b', '2'); }],
      remove: ['removeHeader(x-a)', (r) => r.removeHeader('x-a')],
      end: ['end()', (r) => { r.end(); }],
      endBody: ["end('ab')", (r) => { r.end('ab'); }],
      write: ["write('a')", (r) => { r.write('a'); }],
      destroy: ['destroy()', (r) => { r.destroy(); }],
      flush: ['flushHeaders()', (r) => r.flushHeaders()],
      string: ['_header = text', (r) => { r._header = 'GET /x HTTP/1.1\\r\\nHost: ' + h + '\\r\\n\\r\\n'; }],
      store: ['_storeHeader()', (r) => r._storeHeader('GET / HTTP/1.1\\r\\n', {})],
    };
    const flat = ['Host', h, 'x-a', '1'];
    // http-cookie-agent and http-proxy-agent 7; agent-base 6, whose agents clear later.
    class Clears extends http.Agent {
      addRequest(req, o) { req._header = null; super.addRequest(req, o); }
    }
    class Closes extends http.Agent {
      addRequest(req, o) { req._last = true; req.shouldKeepAlive = false; super.addRequest(req, o); }
    }
    // A socket of the program's own: given in the constructor, or later.
    const own = { createConnection: () => net.connect(port, '127.0.0.1') };
    const late = () => {
      const agent = new http.Agent();
      agent.createConnection = (_, given) => void setImmediate(() => given(null, own.createConnection()));
      return { agent };
    };
    const rows = ${rows};
    for (const [name, options, steps] of rows) {
      const log = [];
      await new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/', ...options }, (res) => {
          res.resume();
          res.on('end', () => { log.push('-> ' + res.statusCode + ' | ' + shown(req._header) + ' ' + req.headersSent); resolve(); });
        });
        req.on('error', (e) => { log.push('-> ' + (e.code ?? e.name)); resolve(); });
        log.push('new ' + state(req));
        for (const [label, run] of steps) {
          let out = 'ok';
          try { run(req); } catch (e) { out = (e.code ?? e.name) + (e.feature ? ' ' + e.feature : ''); }
          log.push(label + ' ' + out + ' | ' + state(req));
          if (out !== 'ok' && out !== 'ERR_HTTP_HEADERS_SENT') { req.destroy(); resolve(); break; }
        }
      });
      console.log(name + '\\n  ' + log.join('\\n  ').replaceAll(String(port), 'PORT'));
    }
    for (const head of heads) console.log(JSON.stringify(head.replaceAll(String(port), 'PORT')));
    bytes.close();
    clearInterval(alive);
  })();
`;
}

const AS_NODE = `[
  ['object GET', { headers: { 'x-a': '1' } }, [step.set, step.end]],
  ['object POST, end with body', { method: 'POST', headers: { 'x-a': '1' } }, [step.endBody]],
  ['object POST, chunked', { method: 'POST', headers: { 'x-a': '1' } }, [step.write, step.end]],
  ['object, flushHeaders', { headers: { 'x-a': '1' } }, [step.flush, step.set, step.render, step.end]],
  ['object, cleared before render', { headers: { 'x-a': '1' } }, [step.null, step.set, step.end]],
  ['object, rendered twice', { headers: { 'x-a': '1' } }, [step.render, step.render, step.end]],
  ['object, rendered, cleared, again', { headers: { 'x-a': '1' } }, [step.render, step.null, step.set, step.remove, step.render, step.end]],
  ['object, ended, cleared', { headers: { 'x-a': '1' } }, [step.end, step.null, step.set]],
  ["object, ''", { headers: { 'x-a': '1' } }, [step.empty, step.set, step.end]],
  ['raw flat', { headers: flat }, [step.set, step.end]],
  ['raw pairs', { headers: [['Host', h], ['x-a', '1']] }, [step.end]],
  ['raw with Cookie', { headers: ['Host', h, 'Cookie', 'mine=1'] }, [step.end]],
  ['raw POST', { method: 'POST', headers: flat }, [step.endBody]],
  ['raw, rendered again', { headers: flat }, [step.render, step.end]],
  ['raw, cleared', { headers: flat }, [step.null, step.end]],
  ['raw, cleared, set, rendered', { headers: flat }, [step.null, step.set, step.render, step.end]],
  ['raw, cleared, set, removed', { headers: flat }, [step.null, step.set, step.remove, step.end]],
  // What the first render read stays with Node's message: the length, a connection that is kept.
  ['raw POST with a length, cleared, rendered', { method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.render, step.endBody]],
  ['raw POST with a length, cleared', { method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.endBody]],
  ['raw, keep-alive, cleared by the agent', { agent: new Clears(), headers: [...flat, 'Connection', 'keep-alive'] }, [step.end]],
  ['raw, close, cleared by the agent', { agent: new Clears(), headers: [...flat, 'Connection', 'close'] }, [step.end]],
  ['raw, keep-alive, the agent closes', { agent: new Closes(), headers: [...flat, 'Connection', 'keep-alive'] }, [step.null, step.end]],
]`;

const OWN_SOCKET = `[
  ['object, cleared before render', { ...own, headers: { 'x-a': '1' } }, [step.null, step.set, step.end]],
  ['object, rendered, cleared, again', { ...own, headers: { 'x-a': '1' } }, [step.render, step.null, step.set, step.render, step.end]],
  ['object, ended, cleared', { ...own, headers: { 'x-a': '1' } }, [step.end, step.null, step.set]],
  ['object POST, no body', { ...own, method: 'POST', headers: { 'x-a': '1' } }, [step.end]],
  ['object POST, end with body', { ...own, method: 'POST', headers: { 'x-a': '1' } }, [step.endBody]],
  ['raw, cleared', { ...own, headers: flat }, [step.null, step.set, step.end]],
  ['raw POST with a length, cleared', { ...own, method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.render, step.endBody]],
  ['raw, keep-alive, the agent closes', { agent: Object.assign(new Closes(), own), headers: [...flat, 'Connection', 'keep-alive'] }, [step.null, step.end]],
  ['raw POST with a length, cleared, a longer body', { ...own, method: 'POST', headers: [...flat, 'Content-Length', '1'] }, [step.null, step.endBody]],
  ['raw POST with a length, cleared, no body', { ...own, method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.end]],
  ['late, raw POST with a length, cleared, no body', { ...late(), method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.end]],
  ['late, raw, cleared', { ...late(), headers: flat }, [step.null, step.set, step.end]],
  ['late, raw POST with a length, cleared', { ...late(), method: 'POST', headers: [...flat, 'Content-Length', '2'] }, [step.null, step.render, step.endBody]],
  ['late, object, ended, cleared', { ...late(), headers: { 'x-a': '1' } }, [step.end, step.null, step.set]],
]`;

it('`_header`: rifty as Node', async () => {
  const program = lifecycle(AS_NODE);
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node).toContain('raw, cleared\n');
  expect(await runInRifty(program)).toBe(node);
}, 60_000);

it('`_header` over a socket of the program’s own: rifty as Node', async () => {
  const program = lifecycle(OWN_SOCKET);
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node).toContain('late, object, ended, cleared\n');
  expect(await runInRifty(program)).toBe(node);
}, 60_000);

it('a head cleared after it went out: `write` and `end` refuse to render a second one, by name', async () => {
  const program = lifecycle(`[
  ['flushed', { headers: { 'x-a': '1' } }, [step.flush, step.null, step.set, step.end]],
  ['written', { method: 'POST', headers: { 'x-a': '1' } }, [step.write, step.null, step.set, step.write]],
  ['written, destroyed', { method: 'POST', headers: { 'x-a': '1' } }, [step.write, step.null, step.destroy, step.end]],
]`);
  const steps = (out: string) =>
    out.split('\n').flatMap((line) => (/^ {2}(?!->)(.*) \| /.exec(line) ?? []).slice(1, 2));
  // Node puts a second head on the wire.
  const node = steps(await runInNode(program, { timeoutMs: 30_000 }));
  expect(node.every((line) => line.endsWith(' ok'))).toBe(true);
  expect(steps(await runInRifty(program))).toEqual([
    'flushHeaders() ok',
    '_header = null ok',
    'setHeader(x-b) ok',
    'end() NotImplementedError http.ClientRequest._implicitHeader',
    "write('a') ok",
    '_header = null ok',
    'setHeader(x-b) ok',
    "write('a') NotImplementedError http.ClientRequest._implicitHeader",
    // Nothing is left to render for: http-proxy-agent refused it, the program ends it later.
    "write('a') ok",
    '_header = null ok',
    'destroy() ok',
    'end() ok',
  ]);
}, 60_000);

it('a raw array’s own `Connection`, nothing cleared: `shouldKeepAlive` and the end of the socket as Node', async () => {
  const program: ParityCase = {
    kind: 'http',
    drainCapMs: 20_000,
    code: `
  const http = require('node:http');
  // The runner's drain counts timers, not sockets.
  const alive = setInterval(() => {}, 1000);
  (async () => {
    const server = http.createServer((q, s) => s.end('ok'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    for (const connection of ['keep-alive', 'x-own', 'close', 'x, close']) {
      const log = [];
      await new Promise((resolve) => {
        const headers = ['Host', 'h', 'Connection', connection];
        const req = http.request({ host: '127.0.0.1', port, agent: new http.Agent(), headers }, (res) => {
          log.push('response ' + req.shouldKeepAlive);
          res.on('end', () => log.push('end')).resume();
        });
        log.push('new ' + req.shouldKeepAlive);
        req.on('socket', (s) => s.on('free', () => log.push('free')).on('close', () => { log.push('socket close'); resolve(); }));
        req.on('close', () => log.push('close ' + req.shouldKeepAlive));
        req.end();
      });
      console.log(connection + ': ' + log.join(', '));
    }
    server.close();
    clearInterval(alive);
  })();
`,
  };
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node).toContain(
    'keep-alive: new true, response true, end, close true, free, socket close\n',
  );
  expect(await runInRifty(program)).toBe(node);
}, 60_000);

it('clearing `_header` calls no builtin a program may have replaced, as Node', async () => {
  const program: ParityCase = {
    kind: 'http',
    code: `
  const http = require('node:http');
  const method = (proto, name) => [proto, name, Object.getOwnPropertyDescriptor(proto, name)];
  const methods = [
    ...['filter', 'some', 'find', 'push', 'map', 'slice', Symbol.iterator].map((n) => method(Array.prototype, n)),
    ...['test', 'exec'].map((n) => method(RegExp.prototype, n)),
    ...['toLowerCase', 'match', 'replace'].map((n) => method(String.prototype, n)),
  ];
  const headers = ['Host', 'h', 'Content-Length', '2', 'Connection', 'keep-alive'];
  for (const [proto, name, own] of methods) {
    const req = http.request({ host: '127.0.0.1', port: 1, method: 'POST', headers });
    req.on('error', () => {});
    let outcome = 'ok';
    Object.defineProperty(proto, name, { ...own, value() { throw new Error('replaced'); } });
    try { req._header = null; } catch (e) { outcome = e.message; }
    Object.defineProperty(proto, name, own);
    console.log(String(name), outcome, req._header, req.headersSent);
    req.destroy();
  }
`,
  };
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node).toContain('filter ok null false\n');
  expect(await runInRifty(program)).toBe(node);
}, 60_000);

const REFUSED = `[
  ['object, ended, cleared, rendered', { headers: { 'x-a': '1' } }, [step.end, step.null, step.render]],
  ['raw, ended, cleared, rendered', { headers: flat }, [step.end, step.null, step.render]],
  ['object, a head of its own', { headers: { 'x-a': '1' } }, [step.string, step.end]],
]`;

it('`_header` rifty refuses by name: a second render of a head gone out, a head of the program’s own', async () => {
  const program = lifecycle(REFUSED);
  const lines = (out: string) =>
    out.split('\n').filter((line) => / \| |^-> |^ {2}-> /.test(line) && !line.includes('new '));
  const node = await runInNode(program, { timeoutMs: 30_000 });
  const rifty = await runInRifty(program);
  // Node: the second render does not reach the wire, the head of its own does.
  expect(node.split('\n').filter((line) => line.startsWith('"'))).toEqual([
    '"GET / HTTP/1.1\\r\\nx-a: 1\\r\\nHost: 127.0.0.1:PORT\\r\\nConnection: keep-alive\\r\\n\\r\\n"',
    '"GET / HTTP/1.1\\r\\nHost: 127.0.0.1:PORT\\r\\nx-a: 1\\r\\nConnection: keep-alive\\r\\n\\r\\n"',
    '"GET /x HTTP/1.1\\r\\nHost: 127.0.0.1:PORT\\r\\n\\r\\n"',
  ]);
  expect(lines(node).map((line) => line.split(' | ')[0]?.trim())).toEqual([
    'end() ok',
    '_header = null ok',
    '_implicitHeader() ok',
    '-> 200',
    'end() ok',
    '_header = null ok',
    '_implicitHeader() ok',
    '-> 200',
    '_header = text ok',
    'end() ok',
    '-> 200',
  ]);
  // `ECONNRESET`: the case destroys a request that refused.
  expect(lines(rifty).map((line) => line.split(' | ')[0]?.trim())).toEqual([
    'end() ok',
    '_header = null ok',
    '_implicitHeader() NotImplementedError http.ClientRequest._implicitHeader',
    '-> ECONNRESET',
    'end() ok',
    '_header = null ok',
    '_implicitHeader() NotImplementedError http.ClientRequest._implicitHeader',
    '-> ECONNRESET',
    '_header = text NotImplementedError http.ClientRequest._header',
    '-> ECONNRESET',
  ]);
}, 60_000);
