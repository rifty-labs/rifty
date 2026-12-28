import type { ParityCase } from '../../src/types.ts';

// Every callback of a client request runs in the store of the call that made the request, a request
// queued by its agent included.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage();
    let timedOut;
    const quiet = new Promise((resolve) => { timedOut = resolve; });
    // The answer ends once the request has: no clock decides which of the two is first.
    const server = http.createServer((q, s) => {
      s.write('a');
      q.resume().on('end', () => (q.url === '/quiet' ? quiet : Promise.resolve()).then(() => s.end('b')));
    });
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const one = (id, options = {}, kill) => S.run(id, () => new Promise((resolve) => {
        const seen = {};
        const at = (name) => { (seen[name] ??= new Set()).add(S.getStore()); };
        const req = http.request({ host: '127.0.0.1', port, agent, method: 'POST', ...options }, (res) => {
          at('callback');
          for (const e of ['data', 'end']) res.on(e, () => at('res ' + e));
        });
        for (const e of ['socket', 'finish', 'response', 'error', 'close', 'timeout']) req.on(e, () => at(e));
        req.on('timeout', timedOut);
        S.run('listener', () => req.on('response', () => at('response')));
        req.on('close', () => S.run('close', () => setTimeout(() => resolve(id + ': ' + Object.keys(seen).filter((k) => !seen.error || k !== 'finish').sort().map((k) => k + '=' + [...seen[k]]).join(' ')), 1)));
        req.end('x', () => at('finish'));
        if (kill) req.on('socket', () => req.destroy(new Error('x')));
      }));
      console.log((await Promise.all(['a', 'b', 'c'].map((id) => one(id)))).join('\\n'));
      console.log(await one('own socket', { agent: false }));
      console.log(await one('timeout', { agent: false, timeout: 1, path: '/quiet' }));
      console.log(await one('refused', { agent: undefined, port: 1 }));
      console.log(await one('destroyed', { agent: false }, true));
      // The store is the request's own, whoever ends it, writes to it or frees its connection.
      await S.run('request', () => new Promise((resolve) => {
        const seen = {};
        const at = (name) => { (seen[name] ??= new Set()).add(S.getStore()); };
        const req = http.request({ host: '127.0.0.1', port, agent: false, method: 'POST' }, (res) => {
          at('callback');
          for (const e of ['data', 'end']) res.on(e, () => at('res ' + e));
          S.run('ender', () => req.end());
        });
        for (const e of ['finish', 'response', 'close']) req.on(e, () => at(e));
        req.on('close', () => { console.log('ended elsewhere:', Object.keys(seen).sort().map((k) => k + '=' + [...seen[k]]).join(' ')); resolve(); });
        req.on('socket', () => S.run('writer', () => req.write('x')));
      }));
      const got = await S.run('axios', async () => { const res = await new Promise((r) => http.get({ host: '127.0.0.1', port, agent }, r)); let n = 0; for await (const c of res) n += c.length; return n + ' ' + S.getStore(); });
      console.log(got, S.getStore());
      agent.destroy();
      server.close();
      // A server's callbacks run in the store of its \`listen()\`.
      const own = http.createServer((q, s) => {
        const seen = ['request ' + S.getStore()];
        q.on('data', () => seen.push('data ' + S.getStore()));
        q.on('end', () => { seen.push('end ' + S.getStore()); s.end('b'); });
        s.on('finish', () => seen.push('finish ' + S.getStore()));
        s.on('close', () => { console.log(seen.join(', '), 'close', S.getStore()); own.close(); });
      });
      S.run('listen', () => own.listen(0, '127.0.0.1', () => S.run('client', () => http.request({ host: '127.0.0.1', port: own.address().port, method: 'POST', agent: false }, (m) => m.resume()).end('x'))));
    });
  `,
} satisfies ParityCase;
