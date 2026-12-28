/**
 * Agents that hand a request a socket of their own: a pool of them, a queue, idle and request
 * timeouts, a `net.Socket` to a server of the program, the base `createConnection` called when no
 * request waits for it.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { Duplex } = require('node:stream');
    let made = 0;
    class Wire extends Duplex {
      constructor(answer) { super(); this.id = ++made; this.asked = 0; this.answer = answer; this.calls = []; }
      _read() {}
      _write(chunk, encoding, done) {
        if (/\\r\\n\\r\\n$/.test(chunk.toString('latin1'))) setImmediate(() => { const text = this.answer(++this.asked, this); if (text) this.push(text); });
        done();
      }
      _final(done) { done(); this.push(null); }
      setKeepAlive(...args) { this.calls.push('setKeepAlive ' + args); return this; }
      setNoDelay(...args) { this.calls.push('setNoDelay ' + args); return this; }
      ref() { this.calls.push('ref'); return this; }
      unref() { this.calls.push('unref'); return this; }
      setTimeout(ms, then) { this.calls.push('setTimeout ' + ms); this.timeout = ms; if (then) ms ? this.once('timeout', then) : this.removeListener('timeout', then); return this; }
    }
    const answer = (body, head = '') => 'HTTP/1.1 200 OK\\r\\n' + head + 'Content-Length: ' + body.length + '\\r\\n\\r\\n' + body;
    class Own extends http.Agent {
      constructor(options, make) { super(options); this.make = make; }
      createConnection(options, done) { return this.make(options, done); }
    }
    const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
    const books = (agent) => ['sockets', 'freeSockets', 'requests'].map((set) => Object.entries(agent[set]).map(([name, list]) => name + '=' + list.length)).join('/') + ' total=' + agent.totalSocketCount;
    const ask = (agent, options = {}) => new Promise((resolve) => {
      const log = [];
      const req = http.get({ host: 'own.test', port: 81, path: '/', agent, ...options }, (res) => {
        let body = '';
        res.on('data', (data) => (body += data));
        res.on('end', () => log.push(res.statusCode + ' ' + body));
      });
      req.on('timeout', () => { log.push('timeout'); req.destroy(); });
      req.on('error', (error) => log.push(error.code + ' ' + error.message));
      req.on('close', () => resolve(log.join() + ' on ' + (req.socket?.id ?? 'none') + ' reused=' + req.reusedSocket + ' keep=' + req.shouldKeepAlive));
    });
    const rows = {
      async 'a pool'() {
        const wires = [];
        const agent = new Own({ keepAlive: true }, () => (wires.push(new Wire((n) => answer('n' + n))), wires.at(-1)));
        const out = [await ask(agent)];
        await settle(5); out.push(books(agent));
        out.push(await ask(agent)); await settle(5);
        out.push(...(await Promise.all([ask(agent), ask(agent)]))); await settle(5);
        out.push(books(agent));
        wires[0].destroy(); await settle(5); out.push(books(agent), wires.map((wire) => wire.calls.join(';')).join(' | '));
        agent.destroy(); await settle(5); out.push(books(agent));
        return out;
      },
      async 'no pool'() {
        const wires = [];
        const agent = new Own({}, () => (wires.push(new Wire(() => answer('x'))), wires.at(-1)));
        const out = [await ask(agent), await ask(agent)]; await settle(5);
        return [...out, books(agent), wires.map((wire) => wire.destroyed).join()];
      },
      async 'a queue'() {
        const agent = new Own({ keepAlive: true, maxSockets: 1 }, () => new Wire((n) => answer('n' + n)));
        const all = Promise.all([ask(agent), ask(agent), ask(agent)]);
        const out = [books(agent), ...(await all)]; await settle(5);
        return [...out, books(agent)];
      },
      async 'a queue, closed each time'() {
        const agent = new Own({ maxSockets: 1 }, () => new Wire(() => answer('x')));
        const out = await Promise.all([ask(agent), ask(agent)]); await settle(5);
        return [...out, books(agent)];
      },
      async 'maxFreeSockets, fifo'() {
        const agent = new Own({ keepAlive: true, maxFreeSockets: 1, scheduling: 'fifo' }, () => new Wire((n) => answer('n' + n)));
        const out = await Promise.all([ask(agent), ask(agent)]); await settle(5);
        out.push(books(agent), await ask(agent));
        return out;
      },
      async 'the server keeps it or not'() {
        const out = [];
        for (const head of ['Connection: close\\r\\n', 'Keep-Alive: timeout=1\\r\\n', 'Keep-Alive: timeout=9\\r\\n']) {
          const agent = new Own({ keepAlive: true, timeout: 5000 }, () => new Wire(() => answer('x', head)));
          out.push(await ask(agent)); await settle(5);
          out.push(books(agent)); agent.destroy();
        }
        return out;
      },
      async 'a pooled socket that closed'() {
        const agent = new Own({ keepAlive: true }, () => new Wire((n) => answer('n' + n)));
        const out = [await ask(agent)]; await settle(5);
        Object.values(agent.freeSockets)[0][0].destroy(new Error('idle'));
        out.push(await ask(agent)); await settle(5);
        return [...out, books(agent)];
      },
      async 'a pooled socket the server closes under a request'() {
        const agent = new Own({ keepAlive: true }, () => new Wire((n, wire) => (n === 1 ? answer('n1') : void wire.push(null))));
        const out = [await ask(agent)]; await settle(5);
        return [...out, await ask(agent)];
      },
      async 'maxTotalSockets and a second origin'() {
        const agent = new Own({ keepAlive: true, maxTotalSockets: 1 }, (options) => new Wire(() => answer(options.host)));
        const out = await Promise.race([Promise.all(['a.test', 'b.test', 'a.test', 'c.test'].map((host) => ask(agent, { host }))), settle(200)]);
        await settle(5);
        return [...(out ?? ['never']), books(agent)];
      },
      async 'a timeout'() {
        const agent = new Own({}, () => { const wire = new Wire(() => void setImmediate(() => wire.emit('timeout'))); return wire; });
        return [await ask(agent, { timeout: 50 })];
      },
      async 'the callback, later'() {
        const agent = new Own({}, (options, done) => void setImmediate(() => done(null, new Wire(() => answer(options.host + ':' + options.port + ' ' + options.servername)))));
        return [await ask(agent)];
      },
      async 'the callback, refused'() {
        const agent = new Own({}, (options, done) => void setImmediate(() => done(Object.assign(new Error('no'), { code: 'ENO' }))));
        const out = [await ask(agent)]; await settle(5);
        return [...out, books(agent)];
      },
      async 'addRequest gives the socket'() {
        const wires = [];
        const out = await ask({ defaultPort: 80, protocol: 'http:', addRequest(req) { wires.push(new Wire(() => answer('x'))); req.onSocket(wires[0]); } });
        await settle(5);
        return [out, wires[0].destroyed];
      },
      async 'socket options before it connects'() {
        const wire = new Wire(() => answer('x'));
        const req = http.request({ host: 'own.test', createConnection: () => wire });
        req.setNoDelay(true); req.setSocketKeepAlive(true, 5); req.setTimeout(70);
        req.end(); req.on('response', (res) => res.resume());
        await new Promise((resolve) => req.on('close', resolve).on('response', (res) => res.on('end', () => setImmediate(resolve))));
        return wire.calls;
      },
      async 'a net.Socket to a server of the program'() {
        const server = http.createServer((req, res) => { let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => { res.setHeader('X-Seen', [req.method, req.url, req.headers.host].join(' ')); res.end('got ' + body); }); });
        await new Promise((resolve) => server.listen(0, resolve));
        const { port } = server.address();
        const talk = (options) => new Promise((resolve) => {
          const log = [];
          const req = http.request({ host: 'far.test', path: '/deep', method: 'POST', headers: { Host: 'far.test' }, ...options }, (res) => {
            log.push(res.statusCode, res.headers['x-seen']); let body = '';
            res.on('data', (data) => (body += data)); res.on('end', () => log.push(body));
          });
          req.on('error', (error) => log.push(error.code)); req.on('close', () => resolve(log.join() + ' reused=' + req.reusedSocket));
          req.write('one '); req.end('two');
        });
        const out = [await talk({ createConnection: () => net.connect(port, '127.0.0.1') })];
        const base = new Own({}, (options, done) => void setImmediate(() => done(null, http.Agent.prototype.createConnection.call(base, { host: '127.0.0.1', port }))));
        out.push(await talk({ agent: base }));
        const kept = new Own({ keepAlive: true }, () => net.connect(port, '127.0.0.1'));
        out.push(await talk({ agent: kept })); await settle(5);
        out.push(await talk({ agent: kept })); kept.destroy();
        const socket = new http.Agent().createConnection({ host: '127.0.0.1', port }, () => log.push('connected'));
        const log = [socket instanceof net.Socket];
        socket.write('GET /bytes HTTP/1.1\\r\\nHost: h\\r\\nConnection: close\\r\\n\\r\\n');
        await new Promise((resolve) => socket.on('data', () => {}).on('close', resolve));
        out.push(log.join()); out.push(await talk({ createConnection: () => net.connect(1, '127.0.0.1') }));
        server.close();
        return out;
      },
    };
    (async () => { for (const [name, row] of Object.entries(rows)) { made = 0; let out; try { out = await row(); } catch (error) { out = ['THREW ' + error.message]; } console.log(name + '\\n  ' + out.join('\\n  ')); } })();
  `,
};

export default c;
