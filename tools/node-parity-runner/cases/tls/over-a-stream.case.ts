import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

/** TLS on a connection that is open already, as STARTTLS: two sockets, or any streams. Sessions, SNI, contexts. */
export default {
  kind: 'http',
  drainCapMs: 20_000,
  setup: {
    files: pemKeys(
      'agent1-key',
      'agent1-cert',
      'agent2-key',
      'agent2-cert',
      'agent6-key',
      'agent6-cert',
      'ca1-cert',
    ),
  },
  code: `
    const tls = require('node:tls');
    const net = require('node:net');
    const { once } = require('node:events');
    const { duplexPair } = require('node:stream');
    const read = (name) => require('node:fs').readFileSync(name + '.pem');
    const pair = (name) => ({ key: read(name + '-key'), cert: read(name + '-cert') });
    const ca = read('ca1-cert');
    const attempt = (name, run) => { try { const v = run(); console.log(name, v === undefined ? 'ok' : v); } catch (e) { console.log(name, e.name, e.code, e.message.split('\\n')[0]); } };
    // The runner does not ask net what holds the process.
    const hold = setInterval(() => {}, 1000);
    (async () => {
      const secureContext = tls.createSecureContext(pair('agent1'));
      const upgrade = async (name, server, client) => {
        const s = new tls.TLSSocket(server, { isServer: true, secureContext, SNICallback: (host, done) => done(null, host === 'two' ? tls.createSecureContext(pair('agent2')) : undefined) });
        const c = tls.connect({ socket: client, ca, servername: name === 'streams' ? 'two' : 'agent1', rejectUnauthorized: name !== 'streams' });
        await Promise.all([once(c, 'secureConnect'), once(s, 'secure')]);
        console.log(name, c.authorized, c.getPeerCertificate().subject.CN, s.servername, c.getProtocol(), c.localPort === client.localPort, c.remoteAddress === client.remoteAddress);
        const big = Buffer.alloc(300_000, 'x');
        c.end(big);
        let size = 0;
        for await (const part of s) size += part.length;
        s.end('got ' + size);
        console.log(String((await c.toArray()).join('')));
        s.destroy(); c.destroy();
      };
      const server = net.createServer();
      await new Promise((ok) => server.listen(0, ok));
      const client = net.connect(server.address().port);
      const [socket] = await once(server, 'connection');
      socket.write('220 ready\\n');
      console.log(String((await once(client, 'data'))[0]).trim());
      client.write('STARTTLS\\n');
      console.log(String((await once(socket, 'data'))[0]).trim());
      for (const s of [client, socket]) { s.removeAllListeners('data'); s.pause(); }
      await upgrade('sockets', socket, client);
      server.close();
      await upgrade('streams', ...duplexPair());

      // Over a socket that is still connecting, to a name and to an address; and at an address of its own.
      const late = tls.createServer(pair('agent1'), (s) => s.end('late'));
      await new Promise((ok) => late.listen(0, ok));
      const { port } = late.address();
      for (const [name, options] of Object.entries({ name: { socket: net.connect(port) }, address: { socket: net.connect(port, '127.0.0.1') }, empty: { socket: new net.Socket() } })) {
        const c = tls.connect({ ...options, ca, servername: 'agent1' });
        if (name === 'empty') options.socket.connect(port);
        console.log(name, c.connecting, String(await c.toArray()), c.authorized);
      }
      late.close();

      // tedious (MSSQL): a stream between TLS and the socket. The peer's end does not overtake this side's.
      const piped = tls.createServer(pair('agent1'), (s) => s.resume());
      await new Promise((ok) => piped.listen(0, ok));
      const [near, far] = duplexPair();
      const under = net.connect(piped.address().port);
      far.pipe(under).pipe(far);
      const over = tls.connect({ socket: near, ca, servername: 'agent1' }, () => over.end('hello')).resume();
      const heard = [];
      for (const event of ['end', 'finish', 'close']) over.on(event, () => heard.push(event));
      await Promise.race([once(over, 'close'), new Promise((ok) => setTimeout(ok, 2000))]);
      console.log(heard.sort().join());
      over.destroy(); under.destroy(); piped.close();

      // Its answer comes after its own end, and an error before 'close'.
      const [here, there] = duplexPair();
      const answers = new tls.TLSSocket(there, { isServer: true, secureContext });
      answers.on('data', (d) => answers.end('re ' + d));
      const asks = tls.connect({ socket: here, ca, servername: 'agent1' });
      asks.end('q');
      console.log(await asks.toArray().then(String, (e) => e.code));
      const rude = net.createServer((s) => s.end());
      await new Promise((ok) => rude.listen(0, ok));
      const bare = new net.Socket();
      const cut = tls.connect({ socket: bare });
      const order = [];
      for (const event of ['end', 'error', 'close']) cut.on(event, (e) => order.push(event, e && e.code || e));
      const gone = new Promise((ok) => cut.on('close', () => setTimeout(ok, 20)));
      bare.connect(rude.address().port, '127.0.0.1');
      await gone;
      console.log(order.join());
      rude.close();

      // A chain to an authority nobody here has: what Node says of a public one without its store, never success.
      const chain = tls.createServer(pair('agent6'), (s) => s.end()).on('tlsClientError', () => {});
      await new Promise((ok) => chain.listen(0, ok));
      const stranger = tls.connect({ port: chain.address().port, servername: 'agent6' }).on('secureConnect', () => console.log('trusted'));
      const [{ code, message }] = await once(stranger, 'error');
      console.log(code, message);
      chain.close();

      attempt('key of another', () => tls.createSecureContext({ key: read('agent2-key'), cert: read('agent1-cert') }) && undefined);
      attempt('no pem', () => tls.createSecureContext({ cert: 'x' }));
      attempt('ciphers', () => tls.createSecureContext({ ciphers: 'none' }));
      attempt('curve', () => tls.createSecureContext({ ecdhCurve: 'none' }));
      attempt('context', () => tls.connect({ port: 1, secureContext: {} }));
      attempt('alpn', () => { const o = {}; tls.convertALPNProtocols(['h2', 'http/1.1'], o); return o.ALPNProtocols.toString('hex'); });
      attempt('ciphers', () => tls.getCiphers().length > 30 && tls.getCiphers().includes('tls_aes_256_gcm_sha384'));
      attempt('extra', () => tls.getCACertificates('extra').length);
      attempt('type', () => tls.getCACertificates('x'));
      attempt('certs', () => tls.setDefaultCACertificates(1));
      tls.setDefaultCACertificates([ca.toString()]);
      console.log(tls.getCACertificates().length, tls.getCACertificates()[0].trim() === ca.toString().trim());
      const own = tls.createServer(pair('agent1'), (s) => s.end('trusted'));
      await new Promise((ok) => own.listen(0, ok));
      const trusted = tls.connect({ port: own.address().port, servername: 'agent1' });
      console.log(String((await trusted.toArray()).join('')), trusted.authorized);
      own.setSecureContext(pair('agent2'));
      const other = tls.connect({ port: own.address().port, servername: 'agent2' });
      const [error] = await once(other, 'error');
      console.log(error.code);
      await new Promise((ok) => own.close(ok));
      clearInterval(hold);
    })();
  `,
} satisfies ParityCase;
