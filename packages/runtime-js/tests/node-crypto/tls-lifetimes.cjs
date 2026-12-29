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
/** For the many: on this curve a handshake takes 0.4 of the processor's time it takes with RSA. */
const P256 = `-----BEGIN CERTIFICATE-----
MIIBejCCAR+gAwIBAgIULuoL2KoYTUfPPBC8mAT+s4tN4IAwCgYIKoZIzj0EAwIw
ETEPMA0GA1UEAwwGYWdlbnQxMCAXDTI2MTIyOTEwMDcxMloYDzIxMjYxMjA1MTAw
NzEyWjARMQ8wDQYDVQQDDAZhZ2VudDEwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AAR5Od8Xy/kN5i59nGNDg2wGysSc0fzOaMpUzPeRhFQ/lXYWCTLDWLejpMfjpijZ
uDzkH8ljGQ2RNnHsorq4Veimo1MwUTAdBgNVHQ4EFgQUR/1YDTowohCM6xIECOrp
T56dJ2cwHwYDVR0jBBgwFoAUR/1YDTowohCM6xIECOrpT56dJ2cwDwYDVR0TAQH/
BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEA6uLB7KkxsL83gtV8sEcHbZGmuVMx
z4sFAu+8BlNfyrICIQDkX3whJbsnBYMdAu4v53fMp26bvcEO+6C68csV5+rJUw==
-----END CERTIFICATE-----
`;
const elliptic = {
  key: `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIFM1E2hTZjz6+qYNfA36348ds3DgveBbPJ8XfcHhT7oloAoGCCqGSM49
AwEHoUQDQgAEeTnfF8v5DeYufZxjQ4NsBsrEnNH8zmjKVMz3kYRUP5V2Fgkyw1i3
o6TH46Yo2bg85B/JYxkNkTZx7KK6uFXopg==
-----END EC PRIVATE KEY-----
`,
  cert: P256,
  ca: P256,
  ecdhCurve: 'X25519',
};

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
async function connection({ ca, ecdhCurve, ...identity } = rsa) {
  const [a, b] = duplexPair();
  const own = tls.createSecureContext({ ...identity, ecdhCurve });
  const trust = tls.createSecureContext({ ca, ecdhCurve });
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
      await closed(elliptic);
      if (i % 20 === 0) globalThis.gc();
    }
    await kept(await closed(elliptic), 1000);
    return globalThis.__tlsMemory();
  };
  // Memory grows by 64 KB pages, once more where the collector came late: a leak grows in each five hundred.
  const grown = [];
  for (let before = await handshakes(200); grown.at(-1) !== 0 && grown.length < 3; ) {
    const after = await handshakes(500);
    grown.push(after - before);
    before = after;
  }
  assert.strictEqual(grown.at(-1), 0, `bytes by five hundred: ${grown}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
