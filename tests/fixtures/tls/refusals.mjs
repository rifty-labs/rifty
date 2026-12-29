// What `node:tls` here is without, each told by the call that asks for it.
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import tls from 'node:tls';

const read = (name) => readFileSync(new URL(`./${name}.pem`, import.meta.url));
const pair = { key: read('agent1-key'), cert: read('agent1-cert') };
const asked = {
  rootCertificates: () => [...tls.rootCertificates],
  'getCACertificates()': () => tls.getCACertificates(),
  "getCACertificates('bundled')": () => tls.getCACertificates('bundled'),
  "getCACertificates('system')": () => tls.getCACertificates('system'),
  enableTrace: () =>
    new tls.TLSSocket(new PassThrough(), { ...pair, isServer: true, enableTrace: true }),
  'enableTrace()': () => new tls.TLSSocket(new PassThrough(), pair).enableTrace(),
  clientCertEngine: () => tls.createSecureContext({ clientCertEngine: 'pkcs11' }),
  privateKeyEngine: () =>
    tls.createSecureContext({
      cert: pair.cert,
      privateKeyEngine: 'pkcs11',
      privateKeyIdentifier: 'a',
    }),
  onread: () =>
    tls
      .connect({ port: 1, onread: { buffer: Buffer.alloc(9), callback() {} } })
      .on('error', () => {}),
};
for (const [name, ask] of Object.entries(asked))
  try {
    ask();
    console.log(name, 'no error');
  } catch ({ name: type, message }) {
    console.log(name, type, message);
  }
process.exit();
