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
      flush: ['flushHeaders()', (r) => r.flushHeaders()],
      string: ['_header = text', (r) => { r._header = 'GET /x HTTP/1.1\\r\\nHost: ' + h + '\\r\\n\\r\\n'; }],
      store: ['_storeHeader()', (r) => r._storeHeader('GET / HTTP/1.1\\r\\n', {})],
    };
    const flat = ['Host', h, 'x-a', '1'];
    const rows = ${rows};
    for (const [name, options, steps] of rows) {
      const log = [];
      await new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/', ...options }, (res) => {
          res.resume();
          res.on('end', () => { log.push('-> ' + res.statusCode); resolve(); });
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
]`;

it('`_header`: rifty as Node', async () => {
  const program = lifecycle(AS_NODE);
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node).toContain('raw, cleared\n');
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
