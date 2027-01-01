// The product's prime searches on the OS's own random numbers, at sizes that end soon: `node-suite.test.ts`
// runs Node's 1024- and 2048-bit files over recorded ones. The native module judges primes and
// signatures; key state and details are asserted as those files do.
'use strict';
const assert = require('node:assert');
const native = process.getBuiltinModule('node:crypto');
const crypto = require('node:crypto');

let calls = 0;
process.on('exit', () => {
  // A throw here leaves the code of process.exit(0) at 0.
  if (calls !== 1) process.exitCode = 1;
  assert.strictEqual(calls, 1, 'generateKeyPair called back once');
});

for (const name of ['createDiffieHellman', 'generateKeyPairSync', 'generateKeyPair'])
  assert.notStrictEqual(crypto[name], native[name]);

// checkPrimeSync has no `safe` option.
const safe = (p) => native.checkPrimeSync(p) && native.checkPrimeSync((p - 1n) / 2n);
// 71 is prime and 35 is not; 15 is not and 7 is.
for (const p of [71n, 15n]) assert(!safe(p), 'not safe');
const [alice, other] = [crypto.createDiffieHellman(512), crypto.createDiffieHellman(512)];
for (const dh of [alice, other]) assert(safe(BigInt(`0x${dh.getPrime('hex')}`)), 'a safe prime');
assert.notStrictEqual(alice.getPrime('hex'), other.getPrime('hex'));
const bob = native.createDiffieHellman(alice.getPrime(), alice.getGenerator());
const [a, b] = [alice.generateKeys(), bob.generateKeys()];
assert.strictEqual(alice.computeSecret(b, null, 'hex'), bob.computeSecret(a, null, 'hex'));
// Both keys there: generateKeys() keeps them.
const privateKey = alice.getPrivateKey();
assert.deepStrictEqual(alice.generateKeys(), a);
assert.deepStrictEqual(alice.getPrivateKey(), privateKey);

const size = { modulusLength: 1024, divisorLength: 160 };
const pem = {
  ...size,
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

crypto.generateKeyPair('dsa', size, (error, publicKey, privateKey) => {
  assert.ifError(error);
  for (const [type, key] of Object.entries({ public: publicKey, private: privateKey })) {
    assert.strictEqual(key.type, type);
    assert.strictEqual(key.asymmetricKeyType, 'dsa');
    assert.deepStrictEqual(key.asymmetricKeyDetails, size);
  }
  calls += 1;
});
