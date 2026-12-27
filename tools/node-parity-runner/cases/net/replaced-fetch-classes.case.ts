import type { ParityCase } from '../../src/types.ts';

// A test environment (vitest's happy-dom) puts its own fetch classes on the global object, one at a
// time here, then all: `node:http` works on with its own.
// Node's `fetch` beside them: tests/browser-unit/happy-dom.spec.ts.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  nodeFetch: true,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { once } = require('node:events');
    const { text } = require('node:stream/consumers');
    const names = ['Headers', 'Request', 'Response'];
    // A DOM library's: it works, and its signal is of no class of Node's.
    class AbortController {
      signal = Object.assign(new EventTarget(), { aborted: false, reason: undefined });
      abort(reason) {
        Object.assign(this.signal, { aborted: true, reason });
        this.signal.dispatchEvent(new Event('abort'));
      }
    }
    const { AbortController: nodes } = globalThis;
    const kept = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const ops = {
      async get(url) {
        const [res] = await once(http.get(url + '/a', { agent: false, headers: { 'x-a': '1' } }), 'response');
        return [res.statusCode, res.headers['x-seen'], res.headers['set-cookie'], await text(res)];
      },
      async empty(url) {
        const req = http.request(url + '/none', { method: 'OPTIONS', agent: false });
        req.end();
        const [res] = await once(req, 'response');
        res.resume();
        return [res.statusCode, res.headers['x-seen']];
      },
      async post(url) {
        const req = http.request(url + '/p', { method: 'POST', agent: false, headers: { 'x-a': '2' } });
        req.write('b');
        req.end('ody');
        const [res] = await once(req, 'response');
        return [res.headers['x-seen'], await text(res)];
      },
      async socket(url) {
        const socket = net.connect(Number(new URL(url).port), '127.0.0.1');
        socket.write('GET /s HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nx-a: 3\\r\\nConnection: close\\r\\n\\r\\n');
        const answer = await text(socket);
        return [answer.split('\\r\\n')[0], /x-seen: (.*)\\r/i.exec(answer)?.[1], answer.includes('GET/s')];
      },
    };
    (async () => {
      const server = http.createServer(async (req, res) => {
        const body = await text(req);
        res.setHeader('x-seen', req.headers['x-a'] ?? 'none');
        res.setHeader('set-cookie', ['a=1', 'b=2']);
        res.statusCode = req.url === '/none' ? 204 : 200;
        res.end(req.url === '/none' ? undefined : req.method + req.url + body);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const url = 'http://127.0.0.1:' + server.address().port;
      for (const set of [...names.map((name) => [name]), names]) {
        for (const name of set)
          Object.defineProperty(globalThis, name, { value: { [name]: class {} }[name], writable: true, configurable: true });
        for (const [op, run] of Object.entries(ops)) {
          let row;
          try { row = await run(url); } catch (e) { row = [e.name, e.message]; }
          console.log(set.join(), op, JSON.stringify(row));
        }
        for (const name of set) Object.defineProperty(globalThis, name, kept[name]);
      }
      globalThis.AbortController = AbortController;
      for (const [op, run] of Object.entries(ops)) {
        let row;
        try { row = await run(url); } catch (e) { row = [e.name, e.message]; }
        console.log('AbortController', op, JSON.stringify(row));
      }
      globalThis.AbortController = nodes;
      server.closeAllConnections();
      server.close();
    })();
  `,
} satisfies ParityCase;
