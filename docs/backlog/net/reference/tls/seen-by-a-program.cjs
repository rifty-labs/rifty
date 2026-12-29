// node seen-by-a-program.cjs DIR (that has selfsigned@3): what a program can tell of a TLS server.
const _fs = require('node:fs');
const https = require('node:https');
const tls = require('node:tls');
const net = require('node:net');
const s = require(`${process.argv[2]}/node_modules/selfsigned`).generate(
  [{ name: 'commonName', value: 'localhost' }],
  { keySize: 2048 },
);
const o = { key: s.private, cert: s.cert };
const srv = https.createServer(o, (_q, r) => r.end('ok'));
srv.on('tlsClientError', (e) => console.log(' server tlsClientError:', e.code));
srv.listen(0, async () => {
  const { port } = srv.address();
  const T = (n, f) =>
    new Promise((ok) =>
      f((...a) => {
        console.log(n, ...a);
        ok();
      }),
    );
  await T('http to an https port:', (d) =>
    require('node:http')
      .get({ port }, (r) => d(r.statusCode))
      .on('error', (e) => d(e.code)),
  );
  await T('raw bytes from the server:', (d) => {
    const c = net.connect(port, () => c.write('GET / HTTP/1.1\r\n\r\n'));
    let g = '';
    c.on('data', (b) => {
      g += b.toString('hex');
    })
      .on('close', () => d(`[${g}] closed`))
      .on('error', (e) => d(e.code));
  });
  await T('strict client:', (d) =>
    https.get({ port }, () => d('ok')).on('error', (e) => d(e.code)),
  );
  await T('wrong name, trusted ca:', (d) =>
    https
      .get({ port, ca: s.cert, servername: 'other.test' }, () => d('ok'))
      .on('error', (e) => d(e.code)),
  );
  await T('fingerprint pin:', (d) => {
    const c = tls.connect({ port, rejectUnauthorized: false }, () => {
      d(
        c.getPeerCertificate().fingerprint256 ===
          new (require('node:crypto').X509Certificate)(s.cert).fingerprint256,
      );
      c.end();
    });
  });
  await T('bad key/cert pair:', (d) => {
    try {
      https.createServer({
        key: s.private,
        cert: require(`${process.argv[2]}/node_modules/selfsigned`).generate(
          [{ name: 'commonName', value: 'b' }],
          { keySize: 2048 },
        ).cert,
      });
      d('ok');
    } catch (e) {
      d(e.code);
    }
  });
  await T('TLS 1.2-only server, 1.3-only client:', (d) => {
    const x = https
      .createServer({ ...o, maxVersion: 'TLSv1.2' })
      .listen(0, () =>
        tls
          .connect({ port: x.address().port, rejectUnauthorized: false, minVersion: 'TLSv1.3' })
          .on('error', (e) => d(e.code)),
      );
  });
  process.exit();
});
