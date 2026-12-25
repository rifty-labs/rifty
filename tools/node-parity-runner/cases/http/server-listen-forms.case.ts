/**
 * `server.listen` argument forms and state (`net.js` `normalizeArgs`): a port string
 * (`process.env.PORT`), nullish port, bad port, a second listen, `listening`, the callback as a
 * `'listening'` listener, `signal`, `close` of a server that is not running, `getConnections`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const e = (f) => { try { f(); return 'ok'; } catch (x) { return x.name + ' ' + x.code + ' ' + x.message; } };
    const free = () => new Promise((ok) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
    const closed = (s) => new Promise((ok) => s.close((err) => ok(err ? err.code + ' ' + err.message : 'closed')));
    (async () => {
      for (const make of [() => http.createServer(), () => net.createServer()]) {
        const port = await free();
        let s = make();
        console.log('before', s.listening, s.address());
        await new Promise((ok) => s.listen(String(port), '127.0.0.1', ok));
        console.log('string port', s.address().port === port, s.listening);
        console.log('again', e(() => s.listen(0)));
        const rival = make();
        const err = await new Promise((ok) => rival.on('error', ok).listen(port, '127.0.0.1', () => ok('bound')));
        console.log('taken', err.code, err.syscall, rival.listening, rival.listenerCount('listening'));
        for (const args of [[String(port)], [{ port: String(port) }]]) {
          const refused = await new Promise((ok) => make().on('error', ok).listen(...args, () => ok('bound')));
          console.log('taken string', refused.code, refused.port === port);
        }
        await new Promise((ok) => s.getConnections((err, n) => ok(console.log('connections', err, n))));
        console.log(await closed(s), s.listening, s.address());
        console.log('twice', await closed(s));

        for (const args of [[], [undefined], [null], [{ port: undefined }], [{ port: null }], [{ port: 0, host: '127.0.0.1' }], [0, '127.0.0.1', 5]]) {
          s = make();
          await new Promise((ok) => s.listen(...args, ok));
          console.log(JSON.stringify(args), s.address().port > 0, await closed(s));
        }
        for (const args of [[{ port: String(port) }], [' ' + port + ' '], ['0x' + port.toString(16)]]) {
          s = make();
          await new Promise((ok) => s.listen(...args, ok));
          console.log('string', s.address().port === port, await closed(s));
        }
        s = make();
        await new Promise((ok) => s.listen('0', ok));
        console.log('string zero', s.address().port > 0, await closed(s));
        for (const p of ['', ' ', '80.5', '65536', { port: '' }, { port: 'abc' }, { port: '80.5' }]) console.log(JSON.stringify(p), e(() => make().listen(p)));
        for (const p of [-1, 65536, 1.5, NaN, {}, { host: 'x' }, true]) console.log(String(p), e(() => make().listen(p)));

        const ac = new AbortController();
        s = make();
        await new Promise((ok) => s.listen({ port: 0, signal: ac.signal }, ok));
        const gone = new Promise((ok) => s.on('close', () => ok('closed by signal')));
        ac.abort();
        console.log(await gone, s.listening);
        console.log('bad signal', e(() => make().listen({ port: 0, signal: 1 })));

        s = make();
        const order = [];
        s.on('listening', () => order.push('event'));
        await new Promise((ok) => s.listen(0, () => { order.push('callback this=' + (typeof s.address().port)); setImmediate(ok); }));
        console.log(order.join(', '), s.listenerCount('listening'));
        await closed(s);
        await new Promise((ok) => s.listen(0, ok));
        console.log('listens again', s.listening);
        await s[Symbol.asyncDispose]();
        console.log('disposed', s.listening);
      }
    })();
  `,
};

export default c;
