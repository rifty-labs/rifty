// Run by tls-suite.test.ts: what holds the module's half of a TLS connection, and what does not.
'use strict';
const assert = require('node:assert');
const { X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { duplexPair } = require('node:stream');
const { setImmediate: turn } = require('node:timers/promises');
const tls = require('node:tls');

const read = (name) =>
  readFileSync(`${__dirname}/../fixtures/node-crypto/test/fixtures/keys/${name}.pem`);
const [key, cert, ca] = ['agent1-key', 'agent1-cert', 'ca1-cert'].map(read);
const rsa = { key, cert, ca };
// For the many: a quarter of the processor's time of a handshake over RSA.
// `openssl req -x509 -key ed25519_private.pem -subj /CN=agent1`, valid as long as the RSA chain: 2022 to 2296.
const ed25519Cert = `-----BEGIN CERTIFICATE-----
MIIBODCB66ADAgECAhQqgpuAur7GqraeWJ6I2qOHSIBiUDAFBgMrZXAwETEPMA0G
A1UEAwwGYWdlbnQxMCAXDTIyMDkwMzIxNDAzN1oYDzIyOTYwNjE3MjE0MDM3WjAR
MQ8wDQYDVQQDDAZhZ2VudDEwKjAFBgMrZXADIQArXAii6qe6IDThvdasxr7Eogoi
l8d601lG/eH18F/vr6NTMFEwHQYDVR0OBBYEFN7F32ZPWg6+rGEAX4AcfzKLBNfK
MB8GA1UdIwQYMBaAFN7F32ZPWg6+rGEAX4AcfzKLBNfKMA8GA1UdEwEB/wQFMAMB
Af8wBQYDK2VwA0EAWqGDaeBOED8W/rffaRtYTYZXseG34s9gmk/Wgh2fAhdWEPvH
Wo3TJF4VUZoqP/IhZQkOZgC0jB3ckFq4DD/SDg==
-----END CERTIFICATE-----
`;
const ed25519 = { key: read('ed25519_private'), cert: ed25519Cert, ca: ed25519Cert };

/** Collects until they are gone; the names of those that stay. */
async function kept(refs, within = 20_000) {
  const end = Date.now() + within;
  for (;;) {
    await turn();
    globalThis.gc();
    for (let i = 0; i < 5; i++) await turn();
    const left = refs.filter(([, ref]) => ref.deref()).map(([name]) => name);
    if (left.length === 0 || Date.now() > end) return left;
  }
}
async function connection({ key, cert, ca } = rsa) {
  const [a, b] = duplexPair();
  const own = tls.createSecureContext({ key, cert });
  const trust = tls.createSecureContext({ ca });
  const server = new tls.TLSSocket(a, { isServer: true, secureContext: own });
  server.on('error', () => {});
  const client = tls.connect({ socket: b, secureContext: trust, servername: 'agent1' });
  await new Promise((ok, no) => client.once('secureConnect', ok).once('error', no));
  const certificate = client.getPeerX509Certificate();
  const handles = { serverHandle: server._handle, clientHandle: client._handle };
  server.end('hello');
  let text = '';
  for await (const part of client) text += part;
  assert.strictEqual(text, 'hello');
  return { server, client, ...handles, own: own.context, trust: trust.context, certificate };
}
const weak = (objects) =>
  Object.entries(objects).map(([name, value]) => [name, new WeakRef(value)]);

(async () => {
  const closed = async (keys) => {
    const all = await connection(keys);
    all.client.destroy();
    all.server.destroy();
    return weak(all);
  };
  assert.deepStrictEqual(await kept(await closed()), []);
  assert.deepStrictEqual(await kept(await (async () => weak(await connection()))()), []);

  // Held by JavaScript alone.
  const { certificate } = await connection();
  const context = tls.createSecureContext({ key, cert });
  await kept(await closed());
  assert.strictEqual(certificate.fingerprint256, new X509Certificate(cert).fingerprint256);
  const [a, b] = duplexPair();
  const server = new tls.TLSSocket(a, { isServer: true, secureContext: context });
  const client = tls.connect({ socket: b, ca, servername: 'agent1' });
  await new Promise((ok, no) => client.once('secureConnect', ok).once('error', no));
  client.destroy();
  server.destroy();

  const handshakes = async (count) => {
    for (let i = 0; i < count; i++) {
      await closed(i % 20 === 0 ? rsa : ed25519);
      if (i % 20 === 0) globalThis.gc();
    }
    // Held, they stay: the bytes below say so, before the limit of the whole.
    await kept(await closed(), 1000);
    return globalThis.__tlsMemory();
  };
  // Memory grows by 64 KB pages, once more where the collector came late: a leak grows in each thousand.
  const grown = [];
  for (let before = await handshakes(200); grown.at(-1) !== 0 && grown.length < 3; ) {
    const after = await handshakes(1000);
    grown.push(after - before);
    before = after;
  }
  assert.strictEqual(grown.at(-1), 0, `bytes by thousand: ${grown}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
