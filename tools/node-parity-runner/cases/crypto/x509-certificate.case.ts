import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from './pem-keys.ts';

/** `crypto.X509Certificate`: Node's class over its C++ and OpenSSL (ADR-0739). Oracle: live Node. */
const c: ParityCase = {
  setup: { files: pemKeys('agent1-cert', 'agent1-key', 'ca1-cert', 'ec_p256_private') },
  code: `
    const crypto = require('node:crypto');
    const fs = require('node:fs');
    const util = require('node:util');
    const { X509Certificate, createPrivateKey, createPublicKey } = crypto;
    const [cert, key, ca, other] = ['agent1-cert', 'agent1-key', 'ca1-cert', 'ec_p256_private'].map((name) => fs.readFileSync(name + '.pem'));
    // Before anything of node:crypto is read.
    class Early extends X509Certificate {}
    const early = new Early(ca);
    console.log(early instanceof X509Certificate, early instanceof Early, early.ca, early.checkIssued(early), Object.getPrototypeOf(Early) === X509Certificate);
    const leaf = new X509Certificate(cert);
    const root = new X509Certificate(ca);
    console.log(util.inspect(leaf));
    console.log(util.inspect(leaf.toLegacyObject()));
    console.log(JSON.stringify(leaf) === cert.toString().trimEnd() + '\\n', String(leaf).length, leaf.raw.length);
    console.log(leaf.ca, root.ca, leaf.issuerCertificate, leaf.publicKey.asymmetricKeyType, leaf.publicKey.asymmetricKeyDetails);
    console.log(leaf.verify(root.publicKey), leaf.verify(createPublicKey(ca)), leaf.verify(leaf.publicKey), leaf.checkIssued(root), root.checkIssued(leaf));
    console.log(leaf.checkPrivateKey(createPrivateKey(key)), leaf.checkPrivateKey(createPrivateKey(other)));
    console.log(leaf.checkHost('agent1'), leaf.checkHost('agent2'), leaf.checkHost('agent1', { subject: 'never' }), leaf.checkEmail('ry@tinyclouds.org'), leaf.checkIP('127.0.0.1'));
    console.log(new X509Certificate(leaf.raw).fingerprint256 === leaf.fingerprint256, new X509Certificate(cert.toString()).serialNumber);
    console.log(leaf instanceof X509Certificate, leaf.constructor === X509Certificate, X509Certificate.name, X509Certificate.length, Object.keys(leaf));
    console.log(Object.getOwnPropertyNames(X509Certificate.prototype).join());
    class Own extends X509Certificate { get cn() { return this.subject.split('CN=')[1].split('\\n')[0]; } }
    console.log(new Own(cert).cn, new Own(cert) instanceof X509Certificate);
    for (const run of [
      () => new X509Certificate('no certificate'), () => new X509Certificate(1), () => X509Certificate(cert),
      () => leaf.checkHost(1), () => leaf.checkHost('agent1', { subject: 'x' }), () => leaf.verify(1), () => leaf.verify(createPrivateKey(key)),
      () => leaf.checkIssued({}), () => leaf.checkPrivateKey(leaf.publicKey),
    ]) {
      try { console.log(run()); } catch (e) { console.log(e.name, e.code, e.message); }
    }
  `,
};
export default c;
