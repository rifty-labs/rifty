import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

/** `tls.createServer` and `tls.connect` over a port and a path: what each end is told, to the close. Oracle: live Node. */
export default {
  kind: 'http',
  drainCapMs: 20_000,
  setup: {
    files: pemKeys(
      'agent1-key',
      'agent1-cert',
      'agent2-key',
      'agent2-cert',
      'agent3-key',
      'agent3-cert',
      'ca1-cert',
      'ca2-cert',
    ),
  },
  code: `
    const tls = require('node:tls');
    const net = require('node:net');
    const { once } = require('node:events');
    const { X509Certificate } = require('node:crypto');
    const read = (name) => require('node:fs').readFileSync(name + '.pem');
    const pair = (name) => ({ key: read(name + '-key'), cert: read(name + '-cert') });
    const ca = read('ca1-cert');
    // The runner does not ask net what holds the process.
    const hold = setInterval(() => {}, 1000);
    (async () => {
      let log = [];
      const say = (...a) => log.push(a.join(' '));
      const flush = (name) => { console.log(name, log.sort().join(' | ')); log = []; };
      const server = tls.createServer({ ...pair('agent1'), ca: read('ca2-cert'), requestCert: true, rejectUnauthorized: false, ALPNProtocols: ['b', 'a'] }, (s) => {
        const { subject } = s.getPeerCertificate();
        say('server', s.encrypted, s.authorized, s.authorizationError, s.getProtocol(), s.getCipher().standardName, s.servername, s.alpnProtocol, subject && subject.CN);
        say('address', s.remoteAddress === undefined, typeof s.remotePort, s.localPort === undefined || s.localPort === server.address().port, s instanceof tls.TLSSocket, s instanceof net.Socket, s.server === server);
        s.on('error', (e) => say('server error', e.code)).on('end', () => say('server end')).on('close', (e) => say('server close', e));
        s.on('data', (d) => { say('server data', d); s.end('bye ' + d); });
      });
      server.on('connection', (raw) => say('raw', raw.encrypted, raw instanceof tls.TLSSocket)).on('tlsClientError', (e, s) => say('tlsClientError', e.code, e.library, e.reason, s.servername));
      for (const at of [0, 'tls.sock']) {
        await new Promise((ok) => server.listen(at, ok));
        const to = at ? { path: at } : { port: server.address().port };
        for (const [name, options] of Object.entries({
          plain: {},
          mutual: pair('agent3'),
          'TLS 1.2': { maxVersion: 'TLSv1.2', ALPNProtocols: ['a', 'c'] },
          cipher: { maxVersion: 'TLSv1.2', ciphers: 'ECDHE-RSA-AES128-GCM-SHA256', ecdhCurve: 'P-256' },
        })) {
          const c = tls.connect({ ...to, ca, servername: 'agent1', ...options });
          c.setKeepAlive(true, 60_000).setNoDelay(true).unref().ref(); // undici, before it connects
          for (const event of ['connect', 'ready', 'secureConnect', 'end', 'error']) c.on(event, (e) => say(event, e && e.code));
          c.on('data', (d) => say('data', d));
          await once(c, 'secureConnect');
          say('client', c.authorized, c.authorizationError, c.getProtocol(), JSON.stringify(c.getCipher()), c.alpnProtocol, c.isSessionReused(), JSON.stringify(c.getEphemeralKeyInfo()));
          const own = c.getPeerCertificate(true);
          say('chain', own.subject.CN, own.issuerCertificate.subject.CN, own.fingerprint256, c.getCertificate() && c.getCertificate().subject && c.getCertificate().subject.CN);
          // Asked twice, Node has none the second time.
          const x509 = c.getPeerX509Certificate();
          say('x509', x509 instanceof X509Certificate, x509 && x509.checkHost('agent1'), c.getPeerX509Certificate());
          c.write('hello');
          const [bad] = await once(c, 'close');
          say('close', bad, c.getProtocol(), c.getPeerCertificate());
          await new Promise((ok) => setTimeout(ok, 30));
          flush([at && 'path', name].join(' '));
        }
        for (const [name, options] of Object.entries({
          'no ca': { ca: undefined },
          'wrong name': { servername: 'other' },
          'own check': { checkServerIdentity: (host, cert) => Object.assign(new Error('mine ' + host + ' ' + cert.subject.CN), { code: 'MINE' }) },
          'no common version': { minVersion: 'TLSv1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' },
          'no common protocol': { ALPNProtocols: ['x'] },
        })) {
          const c = tls.connect({ ...to, ca, servername: 'agent1', ...options });
          c.on('error', (e) => say('error', e.name, e.code, e.message.trim().replace(/^[0-9A-F]+:/, '')));
          await once(c.resume(), 'close').catch(() => {});
          await new Promise((ok) => setTimeout(ok, 30));
          flush([at && 'path', name].join(' '));
        }
        const raw = net.connect(at || to.port, () => raw.write('GET / HTTP/1.1\\r\\n\\r\\n'));
        raw.on('error', () => {}).resume();
        await once(raw, 'close').catch(() => {});
        flush('http');
        await new Promise((ok) => server.close(ok));
      }
      clearInterval(hold);
    })();
  `,
} satisfies ParityCase;
