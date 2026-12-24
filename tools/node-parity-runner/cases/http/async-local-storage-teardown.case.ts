import type { ParityCase } from '../../src/types.ts';

// Whoever ends an exchange (`admin`), its close is told in the store of the request the client's
// socket carries, a pooled one included, and in none on the server.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const S = new AsyncLocalStorage(), g = () => S.getStore() ?? '-', until = async (f) => { while (!f()) await new Promise((r) => setTimeout(r, 1)); };
    const seen = {}, live = {};
    const on = (name, x, events) => { for (const e of events.split(' ')) x.on(e, () => (seen[name + ' ' + e] ??= new Set()).add(g())); };
    const server = http.createServer((q, s) => S.run('server ' + q.url, () => {
      live[q.url] = s;
      on(q.url + ' server req', q, 'aborted close error');
      on(q.url + ' server res', s, 'close finish error');
      if (!q.url.includes('hang')) s.write('x');
      if (q.url.includes('ok')) s.end();
    }));
    S.run('listen', () => server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      const ask = (path, agent = false, options) => S.run('client ' + path, () => {
        const r = http.request({ host: '127.0.0.1', port, path, agent, method: 'POST', ...options }, (m) => { r.m = m; on(path + ' message', m, 'data end aborted close error'); });
        on(path + ' request', r, 'abort timeout error close');
        if (!path.includes('ok')) r.on('socket', (k) => on(path + ' socket', k, 'timeout close'));
        r.write('b');
        return r;
      });
      const pool = () => new http.Agent({ keepAlive: true, maxSockets: 1 });
      const over = (path) => () => seen[path + ' request close'] && seen[path + ' server res close'];
      // Once the exchange stands, \`admin\` ends it.
      const by = async (path, f, agent, open) => {
        const r = ask(path, agent, open);
        if (!open) r.end();
        await until(() => (path.includes('hang') ? live[path] : seen[path + ' message data']));
        S.run('admin', () => f(r, live[path]));
        return r;
      };
      const pooled = async (path, f) => {
        const agent = pool();
        ask(path + 'ok', agent).end();
        await until(over(path + 'ok'));
        await by(path, (r, s) => f(r, s, agent), agent);
        await until(over(path));
        agent.destroy();
      };
      const programs = {
        'res.destroy': () => by('/1', (r, s) => s.destroy()),
        'req.destroy': () => by('/2', (r) => r.destroy()),
        'message.destroy': () => by('/3', (r) => r.m.destroy()),
        'socket.destroy': () => by('/4', (r) => r.socket.destroy()),
        'req.destroy(error)': () => by('/5hang', (r) => r.destroy(new Error('x'))),
        'res.destroy before the head': () => by('/6hang', (r, s) => s.destroy()),
        'req.setTimeout': async () => { const r = await by('/7hang', (r) => r.setTimeout(5)); await until(() => seen['/7hang request timeout']); r.destroy(); },
        'timeout, written by another': async () => { const r = await by('/8hang', (r) => r.write('more'), false, { timeout: 100 }); await until(() => seen['/8hang request timeout']); r.destroy(); },
        'res.end': () => by('/9', (r, s) => s.end('y')),
        'req.abort': () => by('/10', (r) => r.abort()),
        'agent.destroy': () => pooled('/11', (r, s, agent) => agent.destroy()),
        'pooled, res.destroy': () => pooled('/12', (r, s) => s.destroy()),
        'pooled, req.destroy': () => pooled('/13', (r) => r.destroy()),
      };
      await Promise.all(Object.values(programs).map((f) => f()));
      await until(() => Array.from({ length: 13 }, (_, i) => '/' + (i + 1)).every((n) => over(n)() || over(n + 'hang')()));
      server.close();
      for (const k of Object.keys(seen).sort()) console.log(k + ': ' + [...seen[k]].sort());
    }));
  `,
} satisfies ParityCase;
