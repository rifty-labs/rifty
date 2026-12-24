// The product's prime searches on the OS's own random numbers, at sizes that end soon: `node-suite.test.ts`
// runs Node's 1024- and 2048-bit files over recorded ones. The native module judges each result.
'use strict';
const assert = require('node:assert');
const native = process.getBuiltinModule('node:crypto');
const crypto = require('node:crypto');
assert.notStrictEqual(crypto.createDiffieHellman, native.createDiffieHellman);

const [alice, other] = [crypto.createDiffieHellman(512), crypto.createDiffieHellman(512)];
for (const dh of [alice, other])
  assert(native.checkPrimeSync(dh.getPrime(), { safe: true }), 'a safe prime');
assert.notStrictEqual(alice.getPrime('hex'), other.getPrime('hex'));
const bob = native.createDiffieHellman(alice.getPrime(), alice.getGenerator());
const [a, b] = [alice.generateKeys(), bob.generateKeys()];
assert.strictEqual(alice.computeSecret(b, null, 'hex'), bob.computeSecret(a, null, 'hex'));

const pem = {
  modulusLength: 1024,
  divisorLength: 160,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
};
const [dsa, dsa2] = [
  crypto.generateKeyPairSync('dsa', pem),
  crypto.generateKeyPairSync('dsa', pem),
];
assert.notStrictEqual(dsa.publicKey, dsa2.publicKey);
const signature = native.sign('sha256', Buffer.from('text'), dsa.privateKey);
assert(native.verify('sha256', Buffer.from('text'), dsa.publicKey, signature));
